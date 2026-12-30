import { afterAll, expect, test } from 'bun:test';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { DEFAULT_COLLECTION_BINDING_PATH, isLiveMemberRoot, writeCollectionBinding } from '../src/collection-binding.ts';
import { JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity, readRecordPublished } from '../src/job-publication.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj, plantLegacyReopen } from './fixtures.ts';
import { installStrictReads, uninstallStrictReads } from './strict-reads.ts';
import { saveJson, memberFixture, optionRequest, copyRetainedIsolated } from './collection-binding-fixture.ts';

installStrictReads();
afterAll(uninstallStrictReads);

test('bound member supports reopen -> review-tool answer override -> check -> inventory and retained publication', () => {
  const { memberRoot, optionPath, optionSet } = memberFixture('plan-approved');
  writeCollectionBinding(memberRoot, { now: TEST_NOW });

  // Live interview signoff requires formal reopen before changing an interview answer
  const reopenWords = join(memberRoot, 'reopen-words.txt');
  writeFileSync(reopenWords, 'Reopen interview to override seethrough for this member.\n');
  plantLegacyReopen(memberRoot, 'interview', { by: 'user', wordsFile: reopenWords, at: new Date(TEST_NOW - 2000).toISOString() });

  // Draft and register a pending option set for the inherited 'seethrough' waypoint question
  const afterReopen = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  const templateProject = readTemplate('example-numbered/example-project.json');
  const templateSeethrough = arr(obj(templateProject.interview).waypoints)
    .map(obj)
    .find((q) => q.id === 'seethrough')!;
  const origSetRef = obj(obj(templateSeethrough.guide).choice).set as JsonObject;
  const seethroughSet = JSON.parse(readFileSync(join(memberRoot, String(origSetRef.path)), 'utf8')) as JsonObject;
  seethroughSet.id = 'member-override-seethrough';
  seethroughSet.drafted_at = new Date(TEST_NOW - 1000).toISOString();
  seethroughSet.context = optionContext(afterReopen, 'interview', Date.parse(String(seethroughSet.drafted_at)), memberRoot);
  const seethroughPath = 'evidence/interview/member-override-seethrough.json';
  const seethroughBytes = `${JSON.stringify(seethroughSet, null, 2)}\n`;
  writeFileSync(join(memberRoot, seethroughPath), seethroughBytes);
  const seethroughSha = jobHash(Buffer.from(seethroughBytes));
  interviewOptionsCommand(['seethrough', memberRoot, '--file', seethroughPath], TEST_NOW);
  rmSync(reopenWords, { force: true });

  // Bind review job and ingest the user's override through interviewAnswerCommand (--from-review + --why-file)
  const boundProject = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  const jobId = 'synthetic-member-override-job';
  const origin = 'http://127.0.0.1:43123';
  const identity = currentJobIdentity(
    {
      root: memberRoot,
      stateDir: 'unused-private-state',
      fingerprint: 'synthetic',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
    },
    memberRoot,
  );
  writePrivateJson(
    join(realpathSync(memberRoot), JOB_BINDING_FILE),
    {
      schema: 'rig-create/job-binding@1',
      identity,
      jobId,
      origin,
      fetchCapability: 'synthetic-read-grant',
    },
    true,
  );
  boundProject.review_job = { jobId, origin };
  saveJson(join(memberRoot, 'project.json'), boundProject);

  const whyText = 'This member has a translucent veil requiring a member-specific seethrough override.\n';
  const whyFile = join(dirname(memberRoot), 'override-why.txt');
  writeFileSync(whyFile, whyText);
  const selections = arr(seethroughSet.asks)
    .map(obj)
    .map((ask) => ({
      itemId: ask.id,
      optionId: obj(arr(ask.options)[0]).id,
      otherText: null,
    }));

  const wordsFile = join(dirname(memberRoot), 'override-owner-chat.txt');
  writeFileSync(wordsFile, 'Override the seethrough settings for this member.\n');
  const picks = selections.flatMap(sel => ['--pick', `${String(sel.itemId)}=${String(sel.optionId)}`]);
  const rawSelected = interviewAnswerCommand(
    [
      'seethrough',
      realpathSync(memberRoot),
      '--set',
      seethroughPath,
      '--sha256',
      seethroughSha,
      '--by',
      'user',
      ...picks,
      '--owner-chat',
      wordsFile,
      '--said-at',
      new Date(TEST_NOW - 1000).toISOString(),
      '--relayed-by',
      'operator',
      '--why-file',
      whyFile,
    ],
    TEST_NOW,
  );
  const selected = JSON.parse(rawSelected) as JsonObject;
  expect(selected.basis).toBe('overridden');
  expect(selected.overrides).toEqual({
    collection: 'harbour',
    question: 'seethrough',
    collection_answer_at: obj(templateSeethrough.guide).at,
  });
  expect(selected.why_verbatim).toBe(whyText);

  // Check passes at 0 refusals and both inventory + isolated retained publication succeed
  const checkAfter = checkProject(memberRoot, undefined, { now: TEST_NOW });
  expect(checkAfter.ok).toBe(true);
  expect(checkAfter.refusals).toEqual([]);

  // Re-register the reference option set to publish an option-set subject on the reopened overridden member
  const currentProject = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  optionSet.context = optionContext(currentProject, 'interview', Date.parse(String(optionSet.drafted_at)), memberRoot);
  writeFileSync(join(memberRoot, optionPath), `${JSON.stringify(optionSet, null, 2)}\n`);
  interviewOptionsCommand(['reference', memberRoot, '--file', optionPath], TEST_NOW);

  const req = optionRequest(memberRoot);
  const inv = readRecordPublished(req, TEST_NOW);
  expect(inv.files).toContainEqual({
    path: DEFAULT_COLLECTION_BINDING_PATH,
    sha256: String(obj(JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')).collection_binding).sha256),
  });

  const retReq = copyRetainedIsolated(req);
  expect(isLiveMemberRoot(retReq.root)).toBe(false);
  expect(existsSync(join(dirname(dirname(retReq.root)), 'collection.json'))).toBe(false);
  const ret = readRecordPublished(retReq, TEST_NOW);
  expect(ret).toEqual(inv);
});
