import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { asArray, isObject, type Finding } from '../src/check.ts';
import { configInputBindings } from '../src/config-inputs.ts';
import { diffStackCandidates } from '../src/diff-map.ts';
import { ASSEMBLE_ONLY } from '../src/draft-layout.ts';
import { relativeInventory } from '../src/draft-reuse.ts';
import { checkFixLedger, draftLedgerFields } from '../src/fix-ledger.ts';
import { latestPartsReceipt } from '../src/parts-verdict-record.ts';
import { locateParts } from '../src/parts-sections.ts';
import { readVerbatim } from '../src/record-input.ts';
import { refuse } from '../src/refusal.ts';
import { validateRunRecord } from '../src/run-record.ts';
import type { JsonObject } from '../src/templates.ts';
import { sha, readProjectJson, writeProjectJson, walkFiles } from './numbered-io.ts';

/** Seed a retained `drafts[]` entry from existing `derived/drafts/<id>/` files. */
export function seedRetainedDraft(args: string[], now = Date.UTC(2026, 10, 7)): { stdout: string; exit: number } {
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  const known: [string, string][] = [];
  const accepted: [string, string][] = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (arg === '--known-regression' || arg === '--accepted-fail') {
      const value = args[++i]!;
      const split = value.indexOf('=');
      (arg === '--known-regression' ? known : accepted).push([value.slice(0, split), readVerbatim(value.slice(split + 1)).trim()]);
    } else if (['--config', '--from', '--parts', '--reuse', '--reuse-record', '--ledger-report'].includes(arg)) {
      opts[arg] = args[++i]!;
    } else {
      positional.push(arg);
    }
  }
  const id = positional[0]!;
  const dir = realpathSync(resolve(positional[1] ?? process.cwd()));
  const { project } = readProjectJson(dir);
  const from = opts['--from']!;
  const output = walkFiles(join(dir, from)).map(f => ({ path: `${from}/${f.path}`, sha256: f.sha256 }));
  const hasPartsAt = (base: string, requirePng = false) =>
    output.some(f => f.path === `${base}/parts.json`)
    && output.some(f => f.path.startsWith(`${base}/parts/`) && (!requirePng || f.path.endsWith('.png')));
  const build = hasPartsAt(from) && output.some(f => f.path === `${from}/rig/rig.json`);
  const standalone = output.some(f => f.path === `${from}/rig.json`);
  const rigArtifact = (p: string) => /\/(rig|motion|mesh_report|skeleton\.model)\.json$/.test(p);
  const assembled = !build && !standalone && !output.some(f => rigArtifact(f.path))
    ? [from, `${from}/rig`].find(p => hasPartsAt(p, true))
    : undefined;
  const assembleOnly = assembled !== undefined;
  const partsRel = opts['--parts'] ?? assembled ?? from;
  const allParts = walkFiles(join(dir, partsRel)).map(f => ({ path: `${partsRel}/${f.path}`, sha256: f.sha256 }));
  let declaredPaint: string | null = null;
  if (allParts.some(f => f.path === `${partsRel}/parts.json`)) {
    try {
      const m = JSON.parse(readFileSync(join(dir, partsRel, 'parts.json'), 'utf8')) as JsonObject;
      if (isObject(m.painting_in_rig) && typeof m.painting_in_rig.path === 'string') {
        declaredPaint = `${partsRel}/${m.painting_in_rig.path}`;
      }
    } catch { /* ignore */ }
  }
  const partsFiles = allParts.filter(f =>
    f.path === `${partsRel}/parts.json` || f.path.startsWith(`${partsRel}/parts/`) || f.path === declaredPaint);
  const stackCandidates = diffStackCandidates(resolve(dir, partsRel, 'parts.json')).filter(f => existsSync(f));
  if (stackCandidates[0]) {
    const stackRel = relative(dir, stackCandidates[0]).split(sep).join('/');
    if ((standalone || assembleOnly) && !output.some(f => f.path === stackRel)) {
      output.push({ path: stackRel, sha256: sha(readFileSync(stackCandidates[0])) });
    }
  }
  const installed = locateParts(dir)!;
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as { name: string; version: string };
  let producer: JsonObject = { name: pkg.name, version: pkg.version };
  let reuseObj: JsonObject | undefined;
  const reuseId = opts['--reuse'];
  const reuseRecord = opts['--reuse-record'];
  if (reuseId !== undefined) {
    let sourceProject = project;
    let previousBinding: JsonObject | undefined;
    if (reuseRecord !== undefined) {
      const git = (gArgs: string[]) => Bun.spawnSync(['git', '--no-replace-objects', '--literal-pathspecs', ...gArgs], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      const prefix = git(['rev-parse', '--show-prefix']).stdout.toString('utf8').replace(/\n$/, '');
      const targetFile = `${prefix}project.json`;
      let snapBytes: Buffer | undefined;
      for (const line of git(['rev-list', '--objects', '--full-history', 'HEAD', '--', 'project.json']).stdout.toString('utf8').split('\n')) {
        const sp = line.indexOf(' ');
        if (sp < 0 || line.slice(sp + 1) !== targetFile) continue;
        const blob = git(['cat-file', 'blob', line.slice(0, sp)]);
        if (blob.exitCode === 0 && sha(blob.stdout) === reuseRecord) {
          snapBytes = Buffer.from(blob.stdout);
          break;
        }
      }
      if (!snapBytes) throw new Error(`Missing git blob for reuseRecord ${reuseRecord}`);
      const snapRel = `evidence/draft-reuse/${reuseRecord}.json`;
      mkdirSync(dirname(join(dir, snapRel)), { recursive: true });
      writeFileSync(join(dir, snapRel), snapBytes);
      previousBinding = { path: snapRel, sha256: reuseRecord };
      sourceProject = JSON.parse(snapBytes.toString('utf8')) as JsonObject;
    }
    const srcDraft = asArray(sourceProject.drafts).filter(isObject).find(d => d.id === reuseId)!;
    const srcProducer = srcDraft.producer as JsonObject;
    producer = { name: srcProducer.name, version: srcProducer.version };
    const receipt = latestPartsReceipt(sourceProject, reuseId)!;
    const reviewSha = String((receipt.evidence as JsonObject).sha256);
    const relParts = relativeInventory(srcDraft.parts as JsonObject, `drafts[${id}].reuse`);
    const manifestDoc = JSON.parse(readFileSync(join(dir, partsRel, 'parts.json'), 'utf8')) as JsonObject;
    const seethrough = asArray(manifestDoc.parts).filter(isObject).flatMap(part => {
      const fromStr = typeof part.from === 'string' && /^(full|head):[^:]+$/.test(part.from) ? part.from : undefined;
      const taken = asArray(part.taken_layers);
      return fromStr === undefined && taken.length === 0 ? [] : [{
        part: part.name, ...(fromStr !== undefined ? { from: fromStr } : {}), ...(taken.length ? { taken_layers: taken } : {}),
      }];
    });
    reuseObj = {
      draft_id: reuseId,
      review_sha256: reviewSha,
      parts: relParts,
      seethrough,
      ...(previousBinding ? { previous_record: previousBinding } : {}),
    };
  }
  const rigPrefix = build ? `${from}/rig` : from;
  const stampCandidates = assembleOnly
    ? [`${partsRel}/run.json`, ...(partsRel.endsWith('/rig') ? [`${partsRel.slice(0, -4)}/run.json`] : [])]
    : [`${rigPrefix}/run.json`];
  const stampHit = output.find(f => stampCandidates.includes(f.path));
  if (stampHit) {
    const { record: runRec } = validateRunRecord(readFileSync(join(dir, stampHit.path)), stampHit.path, { allowAssembleInputs: assembleOnly });
    const runPkg = runRec.package as JsonObject;
    producer = { name: runPkg.name as string, version: runPkg.version as string };
  }
  const configAbs = realpathSync(resolve(dir, opts['--config']!));
  const configRel = relative(dir, configAbs).split(sep).join('/');
  const configInputs = configInputBindings(dir, opts['--config']!);
  const record: JsonObject = {
    id,
    kind: 'draft-rig',
    ...(assembleOnly ? { layout: ASSEMBLE_ONLY } : {}),
    at: new Date(now).toISOString(),
    producer,
    config: { path: configRel, sha256: sha(readFileSync(configAbs)) },
    parts: { path: partsRel, files: partsFiles },
    files: output,
    ...(configInputs.length ? { config_inputs: configInputs } : {}),
    ...(reuseObj ? { reuse: reuseObj } : {}),
  };
  project.drafts = [...asArray(project.drafts), record];
  if (opts['--ledger-report'] || known.length > 0 || accepted.length > 0) {
    Object.assign(record, draftLedgerFields(dir, project, asArray(project.drafts).length - 1, opts['--ledger-report'], { known, accepted }, now));
    const ledgerRefusals: Finding[] = [];
    checkFixLedger(dir, project, ledgerRefusals, [], now);
    if (ledgerRefusals[0]) refuse(ledgerRefusals[0].code, ledgerRefusals[0].message);
  }
  writeProjectJson(dir, project);
  return { stdout: json ? JSON.stringify(record, null, 2) : `seeded-draft: ${id}`, exit: 0 };
}
