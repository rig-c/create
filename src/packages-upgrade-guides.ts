import { existsSync, lstatSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { AGENT_REFERENCE, expectedAgentGuideFiles, GUIDE_FILES } from './agent-guide.ts';
import { isObject } from './check-context.ts';
import { toolListSubject } from './history-subjects.ts';
import { assertProjectWriterVersion, packageUpgradeFindings } from './package-upgrades.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { assertNoAddedRefusals, checked } from './packages-upgrade-validation.ts';
import { CREATE_PACKAGE } from './pins.ts';
import { assertCleanProjectStep, commitToolWrite, readProjectHeadCommit } from './project-step-commit.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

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

export function formatGuideRewriteLine(entry: GuideRewrite, rehearsal: boolean): string {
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

export function computeGuideWrites(dir: string, originals: ReadonlyMap<string, Buffer | null>, member: boolean): {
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

export function upgradeMemberGuides(dir: string, rehearsal: boolean, json: boolean, now: number): string {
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
