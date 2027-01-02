/** Compare stored collection pins against member builds and disk outputs. */
import type { Finding } from './check.ts';
import {
  type Member, type NumberedPin, SHA256, asArray, asString, buildFiles, current, currentPinProblem,
  currentRig, hashIfPresent, isObject, latestRigVersion, openCollectionGit, outputRole, unverifiedCurrentPin,
} from './pins-check-members.ts';
import { pinPathIsConfined } from './pins-file-path.ts';
import type { StoredPin } from './pins-stored.ts';
import type { JsonObject } from './templates.ts';

function comparePin(m: Member, project: JsonObject, pin: NumberedPin, cv: number, refusals: Finding[]): void {
  const stale = (message: string): void => {
    refusals.push({ code: 'PIN_STALE', path: m.path, message: `${m.path}: ${message}; collection v${cv}'s output is stale until a new collection version pins it` });
  };
  const rigs = asArray(project.versions).filter(isObject).filter(v => v.kind === undefined || v.kind === 'rig');
  const version = pin.selection === 'explicit' ? rigs.find(v => v.n === pin.version) ?? null : latestRigVersion(project);
  if (pin.version === null) {
    if (version !== null) {
      stale(`has rig version ${version.n as number}, which is not pinned (pin v${cv} predates the member's versions[])`);
      return;
    }
    for (const rig of pin.rigs) {
      for (const f of rig.files) {
        if (!pinPathIsConfined(m.dir, f.path)) {
          stale(`${f.role} path from pin v${cv} is not a regular path inside the member (${f.path}, variant ${rig.variant})`);
          continue;
        }
        const disk = hashIfPresent(m.dir, f.path);
        if (disk !== null && disk !== f.sha256) stale(`${f.role} sha256 differs from pin v${cv} (${f.path}, variant ${rig.variant})`);
      }
    }
    return;
  }
  if (version === null) {
    stale(pin.selection === 'explicit' ? `recorded rig version ${pin.version} no longer exists for explicit pin v${cv}` : `has no rig version; pin v${cv} names version ${pin.version}`);
    return;
  }
  const n = version.n as number;
  if (n !== pin.version) {
    stale(`rig version ${n} is not pinned; pin v${cv} names version ${pin.version}`);
    return;
  }
  if (rigs.filter(v => v.n === n).length > 1) {
    stale(`multiple rig versions share version ${n}`);
    return;
  }
  const sourcePaths = asArray(version.outputs).filter(isObject)
    .flatMap(output => outputRole(output) !== null && typeof output.path === 'string' ? [output.path] : []);
  const provenance = version.provenance;
  if (isObject(provenance) && isObject(provenance.config) && typeof provenance.config.path === 'string') sourcePaths.push(provenance.config.path);
  const unconfined = sourcePaths.find(path => !pinPathIsConfined(m.dir, path));
  if (unconfined !== undefined) {
    stale(`rig file ${unconfined} from version ${n} is not a regular path inside the member`);
    return;
  }
  const files = buildFiles(m.dir, version);
  const fileKey = (variant: string, role: string, path: string): string => JSON.stringify([variant, role, path]);
  const now = new Map<string, (typeof files)[number]>();
  for (const file of files) {
    const key = fileKey(file.variant, file.role, file.path);
    const earlier = now.get(key);
    if (earlier !== undefined && earlier.recorded !== file.recorded) {
      stale(`rig version ${n} lists conflicting hashes for ${file.role} ${file.path} (variant ${file.variant})`);
      return;
    }
    now.set(key, file);
  }
  const pinned = new Set<string>();
  for (const rig of pin.rigs) {
    for (const f of rig.files) {
      const key = fileKey(rig.variant, f.role, f.path);
      pinned.add(key);
      const build = now.get(key);
      if (build === undefined) {
        stale(`${f.role} ${f.path} (variant ${rig.variant}) is pinned in v${cv} but version ${n} no longer lists it`);
      } else if (current(build) !== f.sha256 || (pin.selection === 'explicit' && build.recorded !== null && build.recorded !== f.sha256)) {
        stale(`${f.role} sha256 differs from pin v${cv} (${f.path}, variant ${rig.variant}${build.on_disk !== null ? ', hashed on disk' : ''})`);
      }
    }
  }
  for (const f of files) {
    if (!pinned.has(fileKey(f.variant, f.role, f.path))) stale(`${f.role} ${f.path} (variant ${f.variant}) of version ${n} is not pinned in v${cv}`);
  }
}

export function checkPins(dir: string, shown: JsonObject, pins: StoredPin[], members: Member[], refusals: Finding[], warnings: Finding[]): void {
  const cv = shown.n as number;
  const git = pins.some(({ pin }) => 'kind' in pin) ? openCollectionGit(dir) : undefined;
  for (const m of members) {
    const stored = pins.find(({ pin }) => pin.member === m.name);
    if (stored === undefined) {
      if (m.project === null) continue;
      refusals.push({ code: 'PIN_MISSING', path: m.path, message: `${m.path}: is a member but collection v${cv} has no pin for it; its output was not made from a pinned build of this member` });
      continue;
    }
    const { pin, index } = stored;
    if ('kind' in pin) {
      const path = `versions[n=${cv}].pins[${index}]`;
      const problem = currentPinProblem(m, pin, git);
      if (problem !== undefined) {
        refusals.push(unverifiedCurrentPin(path, m.name, problem));
        continue;
      }
      const live = asString(currentRig(m.project)?.files_sha256);
      const pinned = pin.rig.files_sha256;
      if (live !== pinned) {
        const comparison = live !== null && SHA256.test(live) ? `live rig ${live.slice(0, 12)}` : 'no live rig to compare';
        warnings.push({ code: 'PIN_MEMBER_EARLIER', path, message: `${path} (${m.name}): commit ${pin.record.commit} pins rig ${pinned.slice(0, 12)}, ${comparison}. Keep the pinned output, or make a new output and pin the live rig.` });
      }
    } else if (m.project !== null) {
      comparePin(m, m.project, pin, cv, refusals);
    }
  }
  for (const { pin: p } of pins) {
    if (!members.some((m) => m.name === p.member)) {
      refusals.push({ code: 'PIN_UNKNOWN_MEMBER', path: `members[${p.member}]`, message: `collection v${cv} pins '${p.member}', which is not in members[]` });
    }
  }
  for (const o of asArray(shown.outputs)) {
    if (!isObject(o)) continue;
    const path = asString(o.path);
    if (path === null) continue;
    const confined = pinPathIsConfined(dir, path);
    const disk = confined ? hashIfPresent(dir, path) : null;
    if (!confined || (disk !== null && disk !== asString(o.sha256))) {
      warnings.push({ code: 'OUTPUT_CHANGED', path: `versions[${cv}].outputs`, message: `${path} on disk does not hash to collection v${cv}'s record; an output is frozen when pinned` });
    }
  }
}
