import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GUIDE_FILES } from './agent-guide.ts';
import { isObject } from './check-context.ts';
import { toolListSubject } from './history-subjects.ts';
import { isCollectionMemberDir, packageUpgradeFindings } from './package-upgrades.ts';
import { computeGuideWrites, formatGuideRewriteLine, upgradeMemberGuides, type GuideRewrite } from './packages-upgrade-guides.ts';
import { assertRehearsalTarballsUnchanged, planPackagePins, stagePackageInstall } from './packages-upgrade-install.ts';
import { checkNoDuplicateKeys, serializePackageJson } from './packages-upgrade-json.ts';
import { assertNoAddedRefusals, checked, questionSetMove, waypointConfigMoves } from './packages-upgrade-validation.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { writeRecord } from './record-input.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

const UPGRADE_PATHS = ['package.json', 'bun.lock', 'project.json', ...GUIDE_FILES];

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

export function upgradePackages(dir: string, by: string, rehearsal: boolean, json: boolean, now: number, createVersion: string): string {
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
    const { pins, localDeps, rehearsedDeps, packages } = planPackagePins(dir, pkg, dependencies, rehearsal, createVersion);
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
    const nextLock = stagePackageInstall(dir, scratch, rehearsedDeps, createVersion);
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
    assertRehearsalTarballsUnchanged(localDeps);
    const install = lstatSync(join(dir, 'node_modules'), { throwIfNoEntry: false });
    if (install && !install.isDirectory()) {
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
