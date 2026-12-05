import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { AGENT_REFERENCE, expectedAgentGuideFiles, GUIDE_FILES } from './agent-guide.ts';
import { isObject, type CheckReport } from './check.ts';
import { compareCreateTarballPin } from './create-tarball-identity.ts';
import { spawnCommandSync } from './git-spawn.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { acquireBoundJobWrite, jobRuntimeExecArgv } from './job-writer.ts';
import { PACKAGE_NAMES, assertProjectWriterVersion, compareVersions, exactVersion, isCollectionMemberDir, packageUpgradeFindings } from './package-upgrades.ts';
import { CREATE_PACKAGE, PINNED_PACKAGES, runningCreateVersion } from './pins.ts';
import { toolListSubject } from './history-subjects.ts';
import { projectCommandRenderer } from './project-command.ts';
import { assertCleanProjectStep, commitToolWrite, readProjectHeadCommit } from './project-step-commit.ts';
import { writeRecord } from './record-input.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import type { JsonObject } from './templates.ts';

function checkNoDuplicateKeys(text: string): void {
  let at = 0;
  const ws = () => { while (/\s/.test(text[at] ?? '') && at < text.length) at++; };
  const string = () => { const start = at++; while (at < text.length) { if (text[at++] === '"') break; if (text[at - 1] === '\\') at++; } return JSON.parse(text.slice(start, at)) as string; };
  const value = () => {
    ws();
    if (text[at] === '{') {
      at++; ws(); const keys = new Set<string>();
      while (text[at] !== '}') {
        const key = string();
        if (keys.has(key)) refuse('PACKAGE_UPGRADE_INPUT', 'package.json/project.json: duplicate JSON keys; remove the ambiguity before packages upgrade');
        keys.add(key); ws(); at++; value(); ws();
        if (text[at] !== ',') break;
        at++; ws();
      }
      at++;
    } else if (text[at] === '[') {
      at++; ws();
      while (text[at] !== ']') { value(); ws(); if (text[at] !== ',') break; at++; ws(); }
      at++;
    } else if (text[at] === '"') string();
    else { while (at < text.length && !/[\s,\]}]/.test(text[at]!)) at++; }
  };
  value();
}

function serializePackageJson(pkg: JsonObject, original: Buffer): string {
  const text = original.toString('utf8');
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? 2;
  const trailing = text.match(/\r?\n$/)?.[0] ?? '';
  return `${JSON.stringify(pkg, null, indent)}${trailing}`;
}

type UpgradeCheck = CheckReport & { waypoint_configs: Record<string, string[]> | null };
const PARTS_IN_QUESTION_SET = /@rig-c\/parts \d+\.\d+\.\d+/;
/** The question set moves with the parts it names; a string naming no parts version is left for the warning. */
function questionSetMove(project: JsonObject, parts: string): { from: string; to: string } | null {
  const from = isObject(project.interview) ? project.interview.question_set : undefined;
  if (typeof from !== 'string' || !PARTS_IN_QUESTION_SET.test(from) || from.includes(`@rig-c/parts ${parts}`)) return null;
  return { from, to: from.replace(PARTS_IN_QUESTION_SET, `@rig-c/parts ${parts}`) };
}
/** Record waypoints whose config[] is not the set the installed parts places there, matched as the check matches them. */
function waypointConfigMoves(project: JsonObject, placed: Record<string, string[]> | null): { index: number; id: string; from: string[]; to: string[] }[] {
  const waypoints = isObject(project.interview) && Array.isArray(project.interview.waypoints) ? project.interview.waypoints : [];
  return Object.entries(placed ?? {}).flatMap(([id, to]) => {
    const index = waypoints.findIndex(w => isObject(w) && w.id === id);
    if (index < 0) return [];
    const raw = (waypoints[index] as JsonObject).config;
    const from = (Array.isArray(raw) ? raw : []).filter((c): c is string => typeof c === 'string');
    return [...from].sort().join(',') === [...to].sort().join(',') ? [] : [{ index, id, from, to }];
  });
}
function checked(dir: string, project: JsonObject, now: number, installDir?: string): UpgradeCheck {
  const child = spawnCommandSync([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'packages-upgrade-check.ts')], { stdin: Buffer.from(JSON.stringify({ dir, project, now, installDir })) });
  if (child.exitCode !== 0) refuse('PACKAGE_UPGRADE_CHECK_FAILED', 'project.json: check process failed; restore the installed packages and retry packages upgrade');
  return JSON.parse(child.stdout.toString()) as UpgradeCheck;
}

function rehearsalTarballPath(spec: string): string | null {
  if (!spec.startsWith('file:')) return null;
  const tarball = spec.slice('file:'.length);
  if (!tarball.startsWith('/') || tarball.startsWith('//') || resolve(tarball) !== tarball || !tarball.endsWith('.tgz') || basename(tarball) === '.tgz') return null;
  return tarball;
}

const DEFAULT_INSTALL_REFUSAL = 'package.json/bun.lock: staged bun install failed; check registry access and package versions before retrying packages upgrade';
const REHEARSAL_COMMAND = 'rig-create packages upgrade --rehearsal';
const UPGRADE_PATHS = ['package.json', 'bun.lock', 'project.json', ...GUIDE_FILES];

function rehearsalRemedy(dir: string, createSpec?: unknown): string {
  const command = `${REHEARSAL_COMMAND} "$rehearsal_project"`;
  try {
    // Use the existing install only if it is the running build and, when
    // rehearsing a Create tarball, is bound to those same archive bytes.
    const matchesArchive = typeof createSpec !== 'string' || exactVersion(createSpec) ||
      (rehearsalTarballPath(createSpec) !== null && compareCreateTarballPin(dir, createSpec) === 'equal');
    if (matchesArchive && realpathSync(join(dir, 'node_modules/.bin/rig-create')) === realpathSync(join(import.meta.dir, 'cli.ts'))) {
      const rendered = projectCommandRenderer(dir)(command);
      if (rendered !== command) {
        return `from that copy, run (the cd selects the installed build, not the project being checked):\n    (rehearsal_project="$PWD"; ${rendered})`;
      }
    }
  } catch { /* No matching project executable; require an explicit local install in the copy. */ }
  return `install the intended Create build in that copy and run from that copy:\n    ./node_modules/.bin/${REHEARSAL_COMMAND}`;
}

export interface GuideRewrite {
  path: (typeof GUIDE_FILES)[number];
  prior_commit: string | null;
  local_edits?: boolean;
}

const loadInstalledModule = createRequire(import.meta.url);

function installedCreateGuideFiles(dir: string, member: boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const createRoot = member
    ? join(dirname(dirname(dir)), 'node_modules', ...CREATE_PACKAGE.split('/'))
    : join(dir, 'node_modules', ...CREATE_PACKAGE.split('/'));
  if (!existsSync(join(createRoot, 'package.json'))) return out;
  try {
    const entry = loadInstalledModule.resolve(join(createRoot, 'src/agent-guide.ts'));
    for (const key of Object.keys(loadInstalledModule.cache)) {
      if (key.startsWith(createRoot)) delete loadInstalledModule.cache[key];
    }
    const mod = loadInstalledModule(entry) as { renderAgentGuide?: unknown };
    if (typeof mod.renderAgentGuide === 'function') {
      const rendered = String((mod.renderAgentGuide as () => string)());
      const text = member ? rendered.replaceAll('](node_modules/', '](../../node_modules/') : rendered;
      out.set('AGENTS.md', Buffer.from(text, 'utf8'));
    }
  } catch { /* Installed version has no compatible renderAgentGuide export; omit local_edits. */ }
  try {
    const refPath = join(createRoot, 'docs', AGENT_REFERENCE);
    if (statSync(refPath).isFile()) out.set(AGENT_REFERENCE, readFileSync(refPath));
  } catch { /* Installed version has no shipped AGENT-REFERENCE.md; omit local_edits. */ }
  return out;
}

function formatGuideRewriteLine(entry: GuideRewrite, rehearsal: boolean): string {
  const action = rehearsal ? 'would rewrite' : 'rewrote';
  const commitNote = entry.prior_commit !== null ? ` (prior bytes in ${entry.prior_commit})` : ' (no git commit)';
  const localNote = entry.local_edits === true ? '; this file had local edits' : '';
  return `packages: ${action} ${entry.path}${commitNote}${localNote}`;
}

interface GuideWrite {
  path: (typeof GUIDE_FILES)[number];
  bytes: Buffer;
  rewrite: GuideRewrite | null;
}

function computeGuideWrites(dir: string, originals: ReadonlyMap<string, Buffer | null>, member: boolean): {
  guideWrites: GuideWrite[];
  guideRewrites: GuideRewrite[];
  addedGuidePaths: (typeof GUIDE_FILES)[number][];
} {
  if (originals.get('AGENTS.md') === null) return { guideWrites: [], guideRewrites: [], addedGuidePaths: [] };
  const expectedGuides = expectedAgentGuideFiles({ member });
  const installedGuides = installedCreateGuideFiles(dir, member);
  const priorHead = readProjectHeadCommit(dir);
  const guideWrites: GuideWrite[] = [];
  for (const [path, expected] of expectedGuides) {
    const prev = originals.get(path) ?? null;
    if (prev !== null && prev.equals(expected)) continue;
    const installed = installedGuides.get(path);
    const rewrite: GuideRewrite | null = prev === null
      ? null
      : {
        path,
        prior_commit: priorHead,
        ...(installed !== undefined ? { local_edits: !prev.equals(installed) } : {}),
      };
    guideWrites.push({ path, bytes: expected, rewrite });
  }
  return {
    guideWrites,
    guideRewrites: guideWrites.flatMap(w => w.rewrite ? [w.rewrite] : []),
    addedGuidePaths: guideWrites.filter(w => w.rewrite === null).map(w => w.path),
  };
}

function assertNoAddedRefusals(before: CheckReport, after: CheckReport, subjectLabel: string): void {
  const counts = new Map<string, number>();
  const key = (finding: CheckReport['refusals'][number]) => JSON.stringify(finding);
  for (const finding of before.refusals) counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
  for (const finding of after.refusals) {
    const count = counts.get(key(finding)) ?? 0;
    if (!count) refuse('PACKAGE_UPGRADE_REFUSAL', `project.json: ${finding.code} at ${finding.path} changed after upgrading ${subjectLabel}; keep the original pins and resolve this finding before retrying (${finding.message})`);
    counts.set(key(finding), count - 1);
  }
}

function formatUpgradeText(
  upgradeVerb: 'rehearsal would upgrade' | 'upgraded',
  writeVerb: 'would write' | 'wrote',
  tail: string,
  rehearsal: boolean,
  packages: { name: string; from: unknown; to: string }[],
  questionSet: { from: string; to: string } | null,
  waypointMoves: { id: string; from: string[]; to: string[] }[],
  addedGuidePaths: string[],
  guideRewrites: GuideRewrite[],
): string {
  const moved = [
    ...(questionSet ? [`interview.question_set → ${JSON.stringify(questionSet.to)}`] : []),
    ...waypointMoves.map(move => `interview.waypoints[${move.id}].config → [${move.to.join(', ')}]`),
    ...addedGuidePaths.map(path => `${writeVerb} ${path}`),
  ];
  const summary = `packages: ${upgradeVerb} ${packages.map(pin => `${pin.name} ${String(pin.from ?? '(absent)')} → ${pin.to}`).join(', ')}${moved.length ? `; ${moved.join('; ')}` : ''}; ${tail}`;
  return [summary, ...guideRewrites.map(entry => formatGuideRewriteLine(entry, rehearsal))].join('\n');
}

function unpublishedRunningCreate(stderr: string, runningVersion: string): { name: string; version: string } | null {
  const text = stripVTControlCharacters(stderr).replace(/\r\n/g, '\n');
  const resolution = text.split(/^warn:\s+Ignoring lockfile\s*$/m).pop()!;
  const errors = [...resolution.matchAll(/^error:\s+(.+)$/gm)].map(match => match[1]!.trim());
  if (errors.length === 0) return null;
  let unresolved: { name: string; version: string } | null = null;
  let missingOnRegistry = false;
  for (const line of errors) {
    const failed = /^(.+)@([^\s@]+)\s+failed to resolve$/.exec(line);
    if (failed) {
      if (unresolved !== null || failed[1] !== CREATE_PACKAGE || failed[2] !== runningVersion) return null;
      unresolved = { name: failed[1], version: failed[2] };
      continue;
    }
    const noMatch = /^No version matching "([^"]+)" found for specifier "([^"]+)"(?:\s+\(but package exists\))?$/.exec(line);
    if (noMatch) {
      if (noMatch[2] !== CREATE_PACKAGE || noMatch[1] !== runningVersion) return null;
      missingOnRegistry = true;
      continue;
    }
    if (/^GET\s+\S+@rig-c(?:\/|%2[fF])create\s+-\s+404\b/.test(line)) {
      missingOnRegistry = true;
      continue;
    }
    return null;
  }
  return unresolved !== null && missingOnRegistry ? unresolved : null;
}

export function packagesCommand(args: string[], now: number, options?: { runningCreateVersion?: string }): string {
  const usage = 'project.json: use packages upgrade [dir] --by <operator> [--json] | packages upgrade [dir] --rehearsal [--by <operator>] [--json]';
  if (args[0] !== 'upgrade') refuse('PACKAGE_UPGRADE_USAGE', usage, USAGE_EXIT);
  let by: string | undefined; let dirArg: string | undefined; let rehearsal = false; let json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--by' && by === undefined && args[i + 1] && !args[i + 1]!.startsWith('-')) by = args[++i]!;
    else if (arg === '--rehearsal' && !rehearsal) rehearsal = true;
    else if (arg === '--json' && !json) json = true;
    else if (!arg.startsWith('-') && dirArg === undefined) dirArg = arg;
    else refuse('PACKAGE_UPGRADE_USAGE', usage, USAGE_EXIT);
  }
  if (by !== undefined && !by.trim()) refuse('PACKAGE_UPGRADE_USAGE', 'project.json: packages upgrade requires a non-empty --by <operator>', USAGE_EXIT);
  if (!rehearsal && !by) refuse('PACKAGE_UPGRADE_USAGE', 'project.json: packages upgrade requires --by <operator>', USAGE_EXIT);
  const dir = resolve(dirArg ?? process.cwd());
  if (rehearsal) {
    return upgradePackages(dir, by ?? '', true, json, now, options?.runningCreateVersion ?? runningCreateVersion());
  }
  const release = acquireBoundJobWrite(dir, undefined, true, 'packages upgrade');
  let releasePackages: (() => void) | null = null;
  try {
    releasePackages = tryJobDirectoryLock(join(dir, '.rig-create-packages.lock'));
    if (!releasePackages) refuse('PACKAGE_UPGRADE_CONFLICT', 'project.json: cannot acquire the package writer lock; finish or recover the active package write before packages upgrade');
    return upgradePackages(dir, by!, false, json, now, options?.runningCreateVersion ?? runningCreateVersion());
  } finally {
    try { releasePackages?.(); } finally { release(); }
  }
}

function upgradeMemberGuides(dir: string, rehearsal: boolean, json: boolean, now: number): string {
  const memberPaths = ['project.json', ...GUIDE_FILES] as const;
  const originals = new Map<string, Buffer | null>();
  let wroteGuides = false; let saved = false;
  try {
    if (!rehearsal) {
      assertProjectWriterVersion(dir);
      assertCleanProjectStep(dir, GUIDE_FILES, false, 'packages upgrade');
    }
    for (const path of memberPaths) {
      const stat = lstatSync(join(dir, path), { throwIfNoEntry: false });
      if (stat === undefined) originals.set(path, null);
      else if (stat.isFile()) originals.set(path, readFileSync(join(dir, path)));
      else refuse('PACKAGE_UPGRADE_INPUT', `${path}: expected a regular file before packages upgrade`);
    }
    const recordBytes = originals.get('project.json');
    if (!recordBytes) refuse('PACKAGE_UPGRADE_INPUT', 'project.json: missing member record; restore it before packages upgrade');
    let project: JsonObject;
    try { project = JSON.parse(recordBytes.toString()); checkNoDuplicateKeys(recordBytes.toString()); }
    catch (error) { if (error instanceof Refusal) throw error; return refuse('PACKAGE_UPGRADE_INPUT', 'project.json: invalid JSON; restore a valid object before packages upgrade'); }
    if (!isObject(project) || project.schema !== 'rig-create/project@0') refuse('PACKAGE_UPGRADE_INPUT', 'project.json: expected a project object; restore it before packages upgrade');
    const malformed = packageUpgradeFindings(project)[0];
    if (malformed) refuse(malformed.code, malformed.message);
    const before = checked(dir, project, now);
    if (before.stage === null) refuse('PACKAGE_UPGRADE_CHECK_FAILED', 'project.json: check stopped before validating the project; repair its schema and stage before packages upgrade');
    const { guideWrites, guideRewrites, addedGuidePaths } = computeGuideWrites(dir, originals, true);
    if (guideWrites.length === 0) {
      refuse('PACKAGE_UPGRADE_CURRENT', 'AGENTS.md: collection member generated agent guide is already current; no refresh to commit');
    }
    if (rehearsal) {
      if (json) {
        return JSON.stringify({
          rehearsal: true,
          unchanged: true,
          member: true,
          guide_rewrites: guideRewrites,
          ...(addedGuidePaths.length ? { guide_writes: addedGuidePaths } : {}),
        }, null, 2);
      }
      const added = addedGuidePaths.map(path => `would write ${path}`);
      const summary = `packages: rehearsal would refresh member agent guide${added.length ? `; ${added.join('; ')}` : ''}; project left unchanged`;
      return [summary, ...guideRewrites.map(entry => formatGuideRewriteLine(entry, true))].join('\n');
    }
    const guideOriginals = new Map<string, Buffer | null>(GUIDE_FILES.map(path => [path, originals.get(path) ?? null]));
    wroteGuides = true;
    for (const write of guideWrites) writeFileSync(join(dir, write.path), write.bytes);
    const after = checked(dir, project, now);
    assertNoAddedRefusals(before, after, guideWrites.map(w => w.path).join(', '));
    const subject = toolListSubject('packages upgrade', '', guideWrites.map(w => w.path));
    commitToolWrite(dir, 'packages upgrade', GUIDE_FILES, guideOriginals, subject);
    saved = true;
    if (json) {
      return JSON.stringify({
        rehearsal: false,
        member: true,
        guide_rewrites: guideRewrites,
        ...(addedGuidePaths.length ? { guide_writes: addedGuidePaths } : {}),
      }, null, 2);
    }
    const added = addedGuidePaths.map(path => `wrote ${path}`);
    const summary = `packages: refreshed member agent guide${added.length ? `; ${added.join('; ')}` : ''}`;
    return [summary, ...guideRewrites.map(entry => formatGuideRewriteLine(entry, false))].join('\n');
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return refuse('PACKAGE_UPGRADE_INSTALL', 'AGENTS.md: member guide refresh could not complete; restore filesystem access and retry packages upgrade');
  } finally {
    if (wroteGuides && !saved) {
      for (const path of GUIDE_FILES) {
        const bytes = originals.get(path) ?? null;
        if (bytes === null) rmSync(join(dir, path), { force: true });
        else writeFileSync(join(dir, path), bytes);
      }
    }
  }
}

function upgradePackages(dir: string, by: string, rehearsal: boolean, json: boolean, now: number, createVersion: string): string {
  if (isCollectionMemberDir(dir)) return upgradeMemberGuides(dir, rehearsal, json, now);
  let scratch: string | undefined;
  let swapped = false; let saved = false;
  const backup = join(dir, `.node_modules-${randomUUID()}`);
  const originals = new Map<string, Buffer | null>();
  try {
    if (!rehearsal) assertCleanProjectStep(dir, UPGRADE_PATHS, false, 'packages upgrade');
    for (const path of UPGRADE_PATHS) {
      const stat = lstatSync(join(dir, path), { throwIfNoEntry: false });
      if (stat === undefined) originals.set(path, null);
      else if (stat.isFile()) originals.set(path, readFileSync(join(dir, path)));
      else refuse('PACKAGE_UPGRADE_INPUT', `${path}: expected a regular file before packages upgrade`);
    }
    const pkgBytes = originals.get('package.json'); const recordBytes = originals.get('project.json');
    if (!pkgBytes || !recordBytes) refuse('PACKAGE_UPGRADE_INPUT', 'project.json/package.json: missing record or manifest; restore them before packages upgrade');
    let pkg: JsonObject; let project: JsonObject;
    try { pkg = JSON.parse(pkgBytes.toString()); project = JSON.parse(recordBytes.toString()); checkNoDuplicateKeys(pkgBytes.toString()); checkNoDuplicateKeys(recordBytes.toString()); }
    catch (error) { if (error instanceof Refusal) throw error; return refuse('PACKAGE_UPGRADE_INPUT', 'project.json/package.json: invalid JSON; restore valid objects before packages upgrade'); }
    if (!isObject(project) || !isObject(pkg)) refuse('PACKAGE_UPGRADE_INPUT', 'project.json/package.json: expected JSON objects; restore valid objects before packages upgrade');
    if (project.schema !== 'rig-create/project@0' || !pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) refuse('PACKAGE_UPGRADE_INPUT', 'project.json/package.json: expected a project and dependencies object; restore them before packages upgrade');
    const malformed = packageUpgradeFindings(project)[0];
    if (malformed) refuse(malformed.code, malformed.message);
    const dependencies = pkg.dependencies as JsonObject;
    const reviewPin = (JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['@rig-c/review']!;
    const pins: Record<(typeof PACKAGE_NAMES)[number], string> = {
      '@rig-c/core': PINNED_PACKAGES['@rig-c/core'],
      [CREATE_PACKAGE]: createVersion,
      '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'],
      '@rig-c/review': reviewPin,
    };
    // A staging install must not resolve local dependencies against a different directory.
    const localDeps: { name: string; path: string; sha256: string }[] = [];
    const rehearsedDeps = new Set<string>();
    const seenLocalNames = new Set<string>();
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const entries = pkg[section];
      if (entries && typeof entries === 'object') {
        if (rehearsal && Array.isArray(entries)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}: expected a dependency object before packages upgrade`);
        for (const [name, value] of Object.entries(entries)) {
          if (typeof value !== 'string' || !/^(?:file:|link:|workspace:|\.\.?\/|\/)/.test(value)) continue;
          if (!rehearsal) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: live packages upgrade requires a manifest without local dependencies; publish or resolve this dependency. To check a packed build, set its dependency to file:<absolute .tgz> in a disposable project copy, then ${rehearsalRemedy(dir, dependencies[CREATE_PACKAGE])}`);
          const tarball = rehearsalTarballPath(value);
          if (tarball === null) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: --rehearsal accepts only file:<absolute path to an existing .tgz>; pack local dependencies before packages upgrade`);
          let tarballBytes: Buffer;
          try {
            if (!statSync(tarball).isFile()) throw new Error('not a regular file');
            tarballBytes = readFileSync(tarball);
          } catch {
            return refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: rehearsal tarball does not exist or is not a regular file; supply file:<absolute path to an existing .tgz>`);
          }
          if (seenLocalNames.has(name)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: duplicate local dependency across manifest sections; keep each rehearsal tarball in one section`);
          seenLocalNames.add(name);
          if (section === 'dependencies') rehearsedDeps.add(name);
          localDeps.push({ name, path: tarball, sha256: createHash('sha256').update(tarballBytes).digest('hex') });
        }
      }
    }
    const packages = PACKAGE_NAMES.map(name => {
      const rawFrom = dependencies[name] ?? null;
      const from = rehearsedDeps.has(name) ? null : rawFrom;
      const to = pins[name];
      if (!exactVersion(to) || from !== null && !exactVersion(from)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.dependencies[${name}]: expected an exact release version; resolve ranges before packages upgrade`);
      if (from !== null && compareVersions(from as string, to) > 0) refuse('PACKAGE_UPGRADE_DOWNGRADE', `package.json.dependencies[${name}]: ${from} is newer than ${to}; use a newer Create release`);
      for (const section of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
        if (pkg[section] && typeof pkg[section] === 'object' && name in pkg[section]) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: duplicate pin location; keep the release pin in dependencies before packages upgrade`);
      }
      return { name, from, to };
    });
    const current = rehearsedDeps.size === 0 && packages.every(pin => pin.from === pin.to);
    const questionSet = questionSetMove(project, pins['@rig-c/parts']);
    const { guideWrites, guideRewrites, addedGuidePaths } = computeGuideWrites(dir, originals, false);
    const currentRefusal = () => refuse('PACKAGE_UPGRADE_CURRENT', 'package.json.dependencies: all packages already match Create release pins, interview.question_set and waypoint config[] match the installed parts, and the generated agent guide is current; no upgrade to record');
    if (pkg.workspaces) refuse('PACKAGE_UPGRADE_INPUT', 'package.json.workspaces: upgrade a standalone project install; resolve workspace ownership before packages upgrade');
    const before = checked(dir, project, now);
    if (before.stage === null) refuse('PACKAGE_UPGRADE_CHECK_FAILED', 'project.json: check stopped before validating the project; repair its schema and stage before packages upgrade');
    const clearingRehearsal = !rehearsal && before.warnings.some(w => w.code === 'PACKAGE_UPGRADE_REHEARSAL');
    if (current && questionSet === null && !before.warnings.some(w => w.code === 'WAYPOINT_CONFIG_STALE') && guideWrites.length === 0 && !clearingRehearsal) currentRefusal();
    const nextDependencies: JsonObject = { ...dependencies };
    for (const pin of packages) if (!rehearsedDeps.has(pin.name)) nextDependencies[pin.name] = pin.to;
    const manifest = serializePackageJson({ ...pkg, dependencies: nextDependencies }, pkgBytes);
    scratch = mkdtempSync(join(tmpdir(), 'rig-create-packages-'));
    writeFileSync(join(scratch, 'package.json'), manifest);
    const oldLock = originals.get('bun.lock');
    if (oldLock) writeFileSync(join(scratch, 'bun.lock'), oldLock);
    const install = spawnCommandSync([process.execPath, 'install', '--ignore-scripts'], { cwd: scratch });
    if (install.exitCode !== 0 || !existsSync(join(scratch, 'bun.lock'))) {
      const unpublished = rehearsedDeps.has(CREATE_PACKAGE) ? null : unpublishedRunningCreate(install.stderr.toString(), createVersion);
      if (unpublished) {
        refuse(
          'PACKAGE_UPGRADE_INSTALL',
          `package.json/bun.lock: staged bun install failed because running ${unpublished.name}@${unpublished.version} is not published on the registry; run a published Create release for the live upgrade. To check this build, pack it, set ${unpublished.name} to file:<absolute .tgz> in a disposable project copy, then ${rehearsalRemedy(dir)}`,
        );
      }
      refuse('PACKAGE_UPGRADE_INSTALL', DEFAULT_INSTALL_REFUSAL);
    }
    const nextLock = readFileSync(join(scratch, 'bun.lock'));
    const lockSha256 = createHash('sha256').update(nextLock).digest('hex');
    const localDependencies = localDeps.map(({ name, sha256 }) => ({ name, sha256 }));
    const row: JsonObject = { by: by.trim() || 'rehearsal', at: new Date(now).toISOString(), packages, lock_sha256: lockSha256 };
    if (rehearsal) {
      row.rehearsal = true;
      row.local_dependencies = localDependencies;
    }
    if (questionSet) row.question_set = questionSet;
    const history = [...(project.package_upgrades as JsonObject[] | undefined ?? []), row];
    const candidate: JsonObject = rehearsal
      ? structuredClone(project)
      : { ...structuredClone(project), package_upgrades: history };
    if (questionSet) (candidate.interview as JsonObject).question_set = questionSet.to;
    const invalid = packageUpgradeFindings({ ...candidate, package_upgrades: history })[0];
    if (invalid) refuse(invalid.code, invalid.message);
    for (const [path, bytes] of originals) {
      const stat = lstatSync(join(dir, path), { throwIfNoEntry: false });
      const currentBytes = stat?.isFile() ? readFileSync(join(dir, path)) : null;
      const unchanged = bytes === null ? stat === undefined : (stat?.isFile() === true && currentBytes?.equals(bytes) === true);
      if (!unchanged) refuse('PACKAGE_UPGRADE_CONFLICT', `project.json: ${path} changed during installation; retry packages upgrade against the current files`);
    }
    for (const dep of localDeps) {
      let unchanged = false;
      try {
        unchanged = statSync(dep.path).isFile() && createHash('sha256').update(readFileSync(dep.path)).digest('hex') === dep.sha256;
      } catch { unchanged = false; }
      if (!unchanged) refuse('PACKAGE_UPGRADE_CONFLICT', `project.json: rehearsal tarball for ${dep.name} changed during installation; retry packages upgrade --rehearsal against the current tarball`);
    }
    if (existsSync(join(dir, 'node_modules')) && !lstatSync(join(dir, 'node_modules')).isDirectory()) {
      refuse('PACKAGE_UPGRADE_INPUT', 'package.json: node_modules must be a project-owned directory; restore a standalone install before packages upgrade');
    }
    if (!rehearsal) {
      assertCleanProjectStep(dir, UPGRADE_PATHS, false, 'packages upgrade');
      if (existsSync(join(dir, 'node_modules'))) renameSync(join(dir, 'node_modules'), backup);
      swapped = true;
      renameSync(join(scratch, 'node_modules'), join(dir, 'node_modules'));
      // The check sees the candidate install and package pins, but never a committed history row.
      writeFileSync(join(dir, 'package.json'), manifest);
      writeFileSync(join(dir, 'bun.lock'), nextLock);
      for (const write of guideWrites) writeFileSync(join(dir, write.path), write.bytes);
    }
    let after = checked(dir, candidate, now, rehearsal ? scratch : undefined);
    const configs = waypointConfigMoves(candidate, after.waypoint_configs);
    if (configs.length > 0) {
      const waypoints = (candidate.interview as JsonObject).waypoints as JsonObject[];
      for (const move of configs) waypoints[move.index]!.config = move.to;
      row.waypoint_config = configs.map(({ id, from, to }) => ({ id, from, to }));
      const invalidMove = packageUpgradeFindings({ ...candidate, package_upgrades: history })[0];
      if (invalidMove) refuse(invalidMove.code, invalidMove.message);
      after = checked(dir, candidate, now, rehearsal ? scratch : undefined);
    }
    if (current && questionSet === null && configs.length === 0 && guideWrites.length === 0 && !clearingRehearsal) currentRefusal();
    assertNoAddedRefusals(before, after, packages.filter(pin => pin.from !== pin.to).map(pin => pin.name).join(', '));
    const waypointMoves = configs.map(({ id, from, to }) => ({ id, from, to }));
    const sharedJson = {
      // packages previews exact release pins. In rehearsal, local_dependencies identifies the archives actually staged.
      packages,
      ...(questionSet ? { question_set: questionSet } : {}),
      ...(waypointMoves.length ? { waypoint_config: waypointMoves } : {}),
      guide_rewrites: guideRewrites,
    };
    if (rehearsal) {
      if (json) {
        return JSON.stringify({
          rehearsal: true,
          unchanged: true,
          ...sharedJson,
          local_dependencies: localDependencies,
          lock_sha256: lockSha256,
          ...(addedGuidePaths.length ? { guide_writes: addedGuidePaths } : {}),
        }, null, 2);
      }
      const releasePins = packages.filter(pin => !rehearsedDeps.has(pin.name));
      const summary = formatUpgradeText(
        'rehearsal would upgrade',
        'would write',
        'project left unchanged',
        true,
        releasePins,
        questionSet,
        waypointMoves,
        addedGuidePaths,
        guideRewrites,
      );
      if (localDependencies.length === 0) return summary;
      const archives = localDependencies.map(({ name, sha256 }) => `${name} (SHA-256 ${sha256})`);
      return `${summary}\npackages: rehearsed local tarballs in scratch: ${archives.join(', ')}. Live upgrade requires published Rig-C pins and a manifest without local dependencies.`;
    }
    writeRecord(join(dir, 'project.json'), recordBytes, candidate, 'packages', 'PACKAGE_UPGRADE_CONFLICT');
    const changedPins = packages.filter(pin => pin.from !== pin.to).map(pin => `${pin.name} ${pin.to}`);
    const subjectItems = changedPins.length > 0
      ? changedPins
      : [
        ...(questionSet ? [`question_set ${questionSet.to}`] : []),
        ...configs.map(move => `waypoints[${move.id}].config`),
        ...guideWrites.map(write => write.path),
        ...(clearingRehearsal ? ['clear rehearsal'] : []),
      ];
    const subject = toolListSubject('packages upgrade', '', subjectItems);
    commitToolWrite(dir, 'packages upgrade', UPGRADE_PATHS, originals, subject);
    saved = true;
    if (json) {
      return JSON.stringify({
        rehearsal: false,
        ...sharedJson,
        recorded_index: history.length - 1,
      }, null, 2);
    }
    return formatUpgradeText(
      'upgraded',
      'wrote',
      `recorded package_upgrades[${history.length - 1}]`,
      false,
      packages,
      questionSet,
      waypointMoves,
      addedGuidePaths,
      guideRewrites,
    );
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return refuse('PACKAGE_UPGRADE_INSTALL', 'project.json/package.json: package migration could not complete; restore filesystem access and retry packages upgrade');
  } finally {
    try {
      if (swapped && !saved) {
        rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
        if (existsSync(backup)) renameSync(backup, join(dir, 'node_modules'));
        for (const [path, bytes] of originals) if (bytes === null) rmSync(join(dir, path), { force: true }); else writeFileSync(join(dir, path), bytes);
      }
      if (saved) rmSync(backup, { recursive: true, force: true });
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
}
