import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../src/check.ts';
import { isScratchBindingPath } from '../src/scratch-bindings.ts';
import type { JsonObject } from '../src/templates.ts';
import { escapePointer } from './numbered-adapter.ts';
import { walkFiles } from './numbered-io.ts';
import type { RigEvidence } from './numbered-rig-evidence.ts';
import { collectRefs, getJsonPointer, isValidTarget, setJsonPointer } from './numbered-rig-inputs.ts';

export function retainRigConfig({ dir, evidence, retain }: RigEvidence, options: Record<string, string>) {
  const configAbs = resolve(dir, options['--config']!);
  const configDir = dirname(realpathSync(configAbs));
  const configBytes = readFileSync(configAbs);
  const configObj = JSON.parse(configBytes.toString('utf8')) as JsonObject;
  const adapterInputBytes = readFileSync(resolve(dir, options['--path-adapter']!));
  const callerAdapter = JSON.parse(adapterInputBytes.toString('utf8')) as JsonObject[];
  const effectiveAdapter: JsonObject[] = callerAdapter.map(r => structuredClone(r));
  const portable = structuredClone(configObj);
  const configInputSources = new Map<string, string>();
  const copySourceIntoEvidence = (srcAbs: string, relTarget: string, lexicalAbs = srcAbs) => {
    const stat = lstatSync(srcAbs);
    if (stat.isDirectory()) {
      for (const f of walkFiles(srcAbs)) {
        const fileAbs = join(srcAbs, f.path);
        const target = `${evidence}/${relTarget}/${f.path}`;
        retain(target, readFileSync(fileAbs));
        configInputSources.set(target, join(lexicalAbs, f.path));
      }
    } else {
      const target = `${evidence}/${relTarget}`;
      retain(target, readFileSync(srcAbs));
      configInputSources.set(target, lexicalAbs);
    }
  };

  const configRefs = collectRefs(dir, configObj);
  const portableRefs = collectRefs(dir, portable);
  let reqSourcePath: string | undefined;
  let portableReqRel: string | undefined;
  for (const ref of configRefs) {
    const legacyRow = isAbsolute(ref.value)
      ? callerAdapter.find(r => typeof r.at === 'string' && r.after === ref.value && `/${r.at.slice(1).split('.').map(escapePointer).join('/')}` === ref.pointer)
      : undefined;
    const pointerRow = callerAdapter.find(r => r.doc === 'config' && r.pointer === ref.pointer);
    const srcAbs = isAbsolute(ref.value) && legacyRow && typeof legacyRow.before === 'string'
      ? resolve(dir, legacyRow.before)
      : resolve(configDir, ref.value);
    let adaptedValue = ref.value;
    if (pointerRow && typeof pointerRow.after === 'string') {
      adaptedValue = pointerRow.after;
    } else if (legacyRow) {
      adaptedValue = `inputs/${ref.dotPath.split('.').join('/')}`;
    } else if (ref.autoRelocate) {
      adaptedValue = `inputs/${ref.dotPath.split('.').join('/')}`;
      effectiveAdapter.push({
        doc: 'config',
        pointer: ref.pointer,
        before: String(getJsonPointer(configObj, ref.pointer)),
        after: adaptedValue,
      });
    }
    if (adaptedValue !== ref.value || pointerRow !== undefined || (!pointerRow && !legacyRow && ref.autoRelocate)) {
      const pRef = portableRefs.find(r => r.pointer === ref.pointer);
      if (pRef?.set) pRef.set(adaptedValue);
      else setJsonPointer(portable, ref.pointer, adaptedValue);
    }
    if (ref.pointer === '/requirements') {
      reqSourcePath = srcAbs;
      portableReqRel = adaptedValue;
    } else if (existsSync(srcAbs)) {
      copySourceIntoEvidence(srcAbs, adaptedValue, resolve(dirname(configAbs), ref.value));
    }
  }

  let requirementsSourceBinding: JsonObject | undefined;
  let requirementsRuntimeBinding: JsonObject | undefined;
  if (typeof configObj.requirements === 'string' && reqSourcePath && portableReqRel) {
    const reqBytes = readFileSync(reqSourcePath);
    const reqObj = JSON.parse(reqBytes.toString('utf8')) as JsonObject;
    const portableReq = structuredClone(reqObj);
    const reqDir = dirname(reqSourcePath);
    const reqParent = dirname(portableReqRel);
    const setup = isObject(reqObj.setup_painting) ? reqObj.setup_painting : {};
    for (const key of ['figure_mask', 'backdrop'] as const) {
      const entry = setup[key];
      if (!isObject(entry) || typeof entry.path !== 'string' || !entry.path.trim()) continue;
      const pointer = `/setup_painting/${key}/path`;
      const row = callerAdapter.find(r => r.doc === 'requirements' && r.pointer === pointer);
      const assetAbs = resolve(reqDir, entry.path);
      const candidateRel = reqParent === '.' ? entry.path : `${reqParent}/${entry.path}`;
      const autoRel = key === 'backdrop' || isAbsolute(entry.path) || !isValidTarget(entry.path) || !isValidTarget(candidateRel);
      let adaptedVal = entry.path;
      if (row && typeof row.after === 'string') {
        adaptedVal = row.after;
      } else if (autoRel) {
        const fieldPath = `setup_painting/${key}/path`;
        adaptedVal = reqParent === '.' ? `inputs/${fieldPath}` : fieldPath;
        effectiveAdapter.push({ doc: 'requirements', pointer, before: entry.path, after: adaptedVal });
      }
      const relInEv = reqParent === '.' ? adaptedVal : `${reqParent}/${adaptedVal}`;
      retain(`${evidence}/${relInEv}`, readFileSync(assetAbs));
      if (adaptedVal !== entry.path) setJsonPointer(portableReq, pointer, adaptedVal);
    }
    const usesPointerFormat = effectiveAdapter.some(r => r.pointer !== undefined);
    if (usesPointerFormat) {
      const reqSourceRel = relative(dir, reqSourcePath).split(sep).join('/');
      requirementsSourceBinding = {
        ...retain(`${evidence}/requirements-source.json`, reqBytes),
        ...(!reqSourceRel.startsWith('..') && !isScratchBindingPath(reqSourceRel) ? { source_path: reqSourceRel } : {}),
      };
      const runtimeReqBytes = isDeepStrictEqual(reqObj, portableReq)
        ? reqBytes
        : Buffer.from(`${JSON.stringify(portableReq, null, 2)}\n`);
      requirementsRuntimeBinding = retain(`${evidence}/${portableReqRel}`, runtimeReqBytes);
    } else {
      retain(`${evidence}/${portableReqRel}`, reqBytes);
    }
    configInputSources.set(`${evidence}/${portableReqRel}`, reqSourcePath);
  }

  const usesPointerFormat = effectiveAdapter.some(r => r.pointer !== undefined);
  const serializedAdapterBytes = isDeepStrictEqual(callerAdapter, effectiveAdapter)
    ? adapterInputBytes
    : Buffer.from(`${JSON.stringify(effectiveAdapter, null, 2)}\n`);
  const configSourceRel = relative(dir, realpathSync(configAbs)).split(sep).join('/');
  const configSourceBinding: JsonObject = {
    ...retain(`${evidence}/config-source.json`, configBytes),
    ...(!configSourceRel.startsWith('..') && !isScratchBindingPath(configSourceRel) ? { source_path: configSourceRel } : {}),
  };
  const adapterBinding: JsonObject = {
    ...retain(`${evidence}/path-adapter.json`, serializedAdapterBytes),
    ...(usesPointerFormat ? { format: 'json-pointer/1' } : {}),
  };
  const runtimeConfigBytes = isDeepStrictEqual(configObj, portable)
    ? configBytes
    : Buffer.from(`${JSON.stringify(portable, null, 2)}\n`);
  const configBinding = retain(`${evidence}/config.json`, runtimeConfigBytes);
  return {
    configAbs, configObj, configInputSources, configSourceBinding, configBinding,
    requirementsSourceBinding, requirementsRuntimeBinding, adapterBinding,
  };
}
