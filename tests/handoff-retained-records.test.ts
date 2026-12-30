import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { OUTPUT_COMMENT_UNINGESTED_SINCE } from '../src/check-review-comments.ts';
import { choiceVerbatim } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import {
  COMMAND_NOW,
  DIRECTION_UNPUBLISHED,
  GENERATOR_NOTICE,
  NOW,
  OPEN_COMMENT,
  PICK_CHRONOLOGY,
  POST_PICK_PATH,
  SEEDED_REFUSAL,
  checkedWithoutRefusals,
  cli,
  cliAt,
  currentProject,
  expectClean,
  expectParity,
  findingKeys,
  keepComment,
  load,
  offset,
  retainComment,
  save,
  type FindingKey,
} from './handoff-refusal-parity-fixture.ts';

test('#1543 a stored plain remark closes without an owner-reply warning', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const actSha = retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 10_000).toISOString());
  const closure = keepComment(actSha);
  project.comment_closures = [closure];
  save(file, project);
  const bytes = readFileSync(file);

  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([]);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr).toBe(0);
  expect(JSON.parse(handedOff.stdout)).not.toHaveProperty('warnings');
  const next = cli(dir, 'next', '--json');
  expect(next.code, next.stderr).toBe(0);
  expect(JSON.parse(next.stdout)).toMatchObject({ comments: [expect.objectContaining({ comment: 0, closed: true })] });
  const replay = cli(dir, 'comment', '--close', '0', '--act-sha256', actSha, '--no-change', '--reason', String(closure.reason));
  expect(replay.code, replay.stderr).toBe(0);
  expect(readFileSync(file)).toEqual(bytes);
}, 15_000);

test('#1543 a stored anchored comment keeps its legacy no-change warning', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const actSha = retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 10_000).toISOString(), null, undefined, {
    text: 'Here on the displayed rig.',
    anchor: {
      id: 'rig-location', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
      category: 'defect', context: { mode: 'setup', tab: 'view', part: 'face' },
    },
  });
  project.comment_closures = [keepComment(actSha)];
  save(file, project);
  const bytes = readFileSync(file);
  const finding = { code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED', path: 'comment_closures[0]' };

  const checked = checkedWithoutRefusals(dir);
  expect(findingKeys(checked.warnings)).toEqual([finding]);
  expect(checked.comments).toMatchObject([{ comment: 0, closed: true }]);
  const json = cli(dir, 'handoff', '--json');
  expect(json.code, json.stderr).toBe(0);
  expect(findingKeys(JSON.parse(json.stdout).warnings)).toEqual([finding]);
  const text = cli(dir, 'handoff');
  expect(text.code, text.stderr).toBe(0);
  expect(text.stdout).not.toContain('comments[0] closed by agent');
  expect(readFileSync(file)).toEqual(bytes);
}, 15_000);

test('#1486 a stored explicit correction keeps its legacy no-change warning and refuses invalid relays', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const commentAt = Date.parse(NOW) - 10_000;
  const actSha = retainComment(dir, project, 'rig', new Date(commentAt).toISOString(), null, undefined, {
    text: 'Adjust the displayed synthetic pose.',
    anchor: {
      id: 'rig-placement', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
      category: 'defect', context: { correction: { path: 'described', selector: { kind: 'rig', stage: 'rig-review', version: 1 } } },
    },
  });
  // An earlier writer stored no owner-reply fields; it warns even after any cutoff hour.
  const earlier = { ...keepComment(actSha), at: new Date(commentAt + 5_000).toISOString() };
  const finding = { code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED', path: 'comment_closures[0]' };
  project.comment_closures = [earlier];
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([finding]);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr).toBe(0);
  expect(findingKeys(JSON.parse(handedOff.stdout).warnings)).toEqual([finding]);

  // A stamped acceptance also requires a disposition for the comment.
  obj(arr(project.advances).at(-1)).comment_dispositions = [];
  // The owner-reply writer's fields without valid authority refuse at any date.
  project.comment_closures = [{
    ...earlier, by: 'owner', source: OWNER_CHAT_SOURCE, answers_comment: actSha,
    owner_words: 'Keep the displayed synthetic pose.', said_at: new Date(commentAt - 1_000).toISOString(), relayed_by: 'operator',
  }];
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // The reply fields without the owner's words cannot stand in for the relay.
  const stamped = obj(arr(project.comment_closures)[0]);
  delete stamped.owner_words;
  stamped.said_at = new Date(commentAt + 1_000).toISOString();
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // A non-agent actor is also the owner-reply writer's stamp: without any reply field it still refuses.
  for (const key of ['answers_comment', 'owner_words', 'said_at', 'relayed_by', 'source']) delete stamped[key];
  expect(stamped.by).toBe('owner');
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // The earlier writer's row (agent, no reply fields), dated after the cutoff hour, still warns.
  expect((earlier as Record<string, unknown>).by).toBe('agent');
  expect(Date.parse(earlier.at)).toBeGreaterThan(Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE));
  project.comment_closures = [earlier];
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([finding]);
  expect(cli(dir, 'handoff', '--json').code).toBe(0);
  const bytes = readFileSync(file);
  const replay = cli(dir, 'comment', '--close', '0', '--act-sha256', actSha, '--no-change', '--reason', String(earlier.reason));
  expect(replay.code, replay.stderr).toBe(1);
  expect(replay.stderr).toContain(finding.code);
  expect(readFileSync(file)).toEqual(bytes);
}, 15_000);

test('#1487 a stored composition pick is keyed on the options writer stamp, not its date', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = obj(stamped.choice);
  expect(choice.registered_at).toBeDefined();
  const stampFinding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.choice.registered_at` };

  // An earlier options writer stored no stamp and the displayed contributions as verbatim.
  const earlierChoice = structuredClone(choice);
  delete earlierChoice.registered_at;
  delete earlierChoice.delegation_reason;
  item.guide = { ...stamped, choice: earlierChoice, verbatim: choiceVerbatim(arr(earlierChoice.picks).map(obj), earlierChoice.note) };
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([stampFinding]);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  const handoffWarnings = (JSON.parse(handedOff.stdout) as { warnings?: Finding[] }).warnings ?? [];
  expect(findingKeys(handoffWarnings)).toEqual([stampFinding]);
  // The stored honest pick needs nothing: the warning says so and carries no remedy.
  expect(handoffWarnings[0]!.message).toBe(`${stampFinding.path}: the option set was registered by an earlier release, which did not record its registration time. The pick stands; no action is needed.`);

  // A stamp whose registration evidence does not hold refuses at any date.
  const controls: [string, FindingKey][] = [
    [offset(String(stamped.at), 1_000), { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` }],
    ['invalid', stampFinding],
  ];
  for (const [registeredAt, expected] of controls) {
    item.guide = { ...stamped, choice: { ...choice, registered_at: registeredAt } };
    save(file, project);
    const refused = expectParity(dir, [expected]);
    // Only a stamped set's refusal carries the remedy.
    expect(refused.refusals[0]!.message).toContain("Retain the direction plan and register the inputs and options before showing them, then relay the owner's actual --said-at.");
  }
}, 15_000);

test('#1514 a release-era composition pick can name a plate without a registration time', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const background = arr(project.inputs).map(obj).find(row => row.path === 'inputs/background.png')!;
  delete background.at;
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  expect(Date.parse(String(stamped.at))).toBeGreaterThan(Date.parse('2026-12-04T12:00:00Z'));
  item.guide = { ...stamped, choice, verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  save(file, project);

  const finding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` };
  expect(findingKeys(checkedWithoutRefusals(dir).warnings))
    .toContainEqual(finding);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  expect(findingKeys(JSON.parse(handedOff.stdout).warnings)).toEqual([finding]);

  item.guide = stamped;
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 a direction plan revised between the pick and its relay warns on a release-era pick', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  const plans = arr(obj(project.interview).step_plans);
  const plan = obj(plans.find(row => obj(row).step === 'direction'));
  plans.push({ ...plan, at: offset(String(stamped.at), -1) });
  item.guide = { ...stamped, choice, verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  save(file, project);

  const finding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` };
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  for (const warnings of [checkReport.warnings, handoffReport.warnings ?? []]) {
    expect(warnings).toContainEqual(expect.objectContaining({
      ...finding, message: expect.stringContaining('precedes the selected direction plan'),
    }));
  }

  item.guide = stamped;
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 a release-era coarse pick time warns in check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  const set = load(join(dir, String(obj(choice.set).path)));
  const pick: JsonObject = { ...stamped, choice, said_at: offset(String(set.drafted_at), -1),
    verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  // Model a pick relayed by Create 3.0.0, which did not stamp relay_chronology_checked.
  delete pick.relay_chronology_checked;
  item.guide = pick;
  save(file, project);

  const finding = { code: 'INTERVIEW_PICK_PREDATES_OPTIONS', path: `${POST_PICK_PATH}.said_at` };
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(checkReport.warnings)).toContainEqual(finding);
  expect(findingKeys(handoffReport.warnings ?? [])).toContainEqual(finding);

  item.guide = { ...pick, relay_chronology_checked: true };
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 coarse release-era signoff and plan feedback warn in check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const index = arr(project.signoffs).findIndex(row => obj(row).stage === 'parts-review');
  const signature = obj(arr(project.signoffs)[index]);
  // Model a signoff relayed by Create 3.0.0, which did not stamp relay_chronology_checked.
  delete signature.relay_chronology_checked;
  const parts = obj(obj(project.current).parts);
  const run = load(join(dir, String(obj(parts.run).path)));
  signature.said_at = offset(String(run.finished_at), -1);
  const plan = obj(arr(obj(project.interview).step_plans)[0]);
  const feedback: JsonObject = { source: OWNER_CHAT_SOURCE, by: 'owner', relayed_by: 'operator',
    owner_words: 'Keep the proposed parts.', said_at: offset(String(plan.at), -1), at: offset(String(plan.at), 1) };
  plan.feedback = [feedback];
  save(file, project);

  const findings = [
    { code: 'SIGNOFF_PREDATES_OUTPUT', path: `signoffs[${index}].said_at` },
    { code: 'STEP_PLAN_FEEDBACK_PREDATES_PLAN', path: 'interview.step_plans[0].feedback[0]' },
  ];
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(checkReport.warnings)).toEqual(findingKeys(findings));
  expect(findingKeys(handoffReport.warnings ?? [])).toEqual(findingKeys(findings));

  signature.relay_chronology_checked = true;
  feedback.relay_chronology_checked = true;
  save(file, project);
  expectParity(dir, findings);
}, 15_000);

test('stored acceptance uses the publication citation to distinguish older writes from invalid evidence', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance).toMatchObject({ from_stage: 'direction', stage: 'accepted', post_not_passed: false });
  const citation = obj(acceptance.direction_publication);
  const clean = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(clean.checkReport.warnings)).not.toContainEqual(DIRECTION_UNPUBLISHED);
  expect(findingKeys(clean.handoffReport.warnings ?? [])).not.toContainEqual(DIRECTION_UNPUBLISHED);

  const later = new Date(EXAMPLE_NOW + 24 * 60 * 60 * 1000).toISOString();
  acceptance.at = later;
  delete acceptance.direction_publication;
  save(file, project);
  for (const args of [['interview', '--check', '--json'], ['handoff', '--json']]) {
    const result = cliAt(dir, later, {}, ...args);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    const warnings = JSON.parse(result.stdout).warnings as Finding[];
    expect(findingKeys(warnings)).toContainEqual(DIRECTION_UNPUBLISHED);
    expect(warnings.find(finding => finding.code === DIRECTION_UNPUBLISHED.code)!.message).toBe(
      'current.direction: the acceptance was written by an earlier release, which did not record a publication of the direction. The acceptance stands; publishing the direction with rig-create job open --current direction and running rig-create advance accepted again binds one.');
  }

  acceptance.at = NOW;
  const damaged = { ...citation };
  delete damaged.version_sha256;
  acceptance.direction_publication = damaged;
  save(file, project);
  expectParity(dir, [DIRECTION_UNPUBLISHED]);
}, 15_000);

test('seeded stored acceptance checks generator provenance against the registered painting', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  expect(obj(obj(arr(project.advances).at(-1)).direction_publication).seeded).toBe(true);
  const provenance = obj(project.generator_provenance);
  expectClean(dir, { record: 'current.rig' });

  for (const args of [['next'], ['interview', '--check'], ['handoff']]) {
    for (const flags of [[], ['--json']]) {
      const result = cli(dir, ...args, ...flags);
      expect(result.code, result.stderr || result.stdout).toBe(0);
      expect(result.stderr.trim().split('\n')).toEqual([GENERATOR_NOTICE]);
      if (flags.length) expect(JSON.parse(result.stdout)).not.toHaveProperty('generator_provenance');
    }
  }
  delete project.generator_provenance;
  save(file, project);
  expectParity(dir, [SEEDED_REFUSAL]);
  project.generator_provenance = { ...provenance, painting_sha256: sha256('different artwork') };
  save(file, project);
  expectParity(dir, [SEEDED_REFUSAL]);
}, 15_000);
