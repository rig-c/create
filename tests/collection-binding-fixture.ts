import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { jobHash } from '../src/job-outbox.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { stageIndex } from '../src/stages.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, fixture, obj, retainSignoffs } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export function saveJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function snapshot(root: string): unknown[] {
  const directory = lstatSync(root);
  return [
    directory.mode,
    directory.mtimeMs,
    directory.ctimeMs,
    readdirSync(root)
      .sort()
      .map((name) => {
        const path = join(root, name);
        const stat = lstatSync(path);
        return [
          name,
          stat.mode,
          stat.mtimeMs,
          stat.ctimeMs,
          stat.isSymbolicLink() ? `symlink:${stat.size}` : stat.isDirectory() ? snapshot(path) : jobHash(readFileSync(path)),
        ];
      }),
  ];
}

interface MemberFixture {
  readonly container: string;
  readonly collectionFile: string;
  readonly memberRoot: string;
  readonly optionPath: string;
  readonly optionSet: JsonObject;
}

/**
 * Builds a synthetic collection (`harbour`) and a member (`members/hero`) at `stage`
 * where:
 * - `rig_type` and `seethrough` are inherited from `../../collection.json` (with collection `history[]`);
 * - `assemble` overrides the collection's `assemble` guide (with a matching `overrides[]` entry);
 * - `reference` has a local choice answer and (at `interview`) a pending option set ready to publish.
 */
export function memberFixture(stage: 'interview' | 'plan-approved' = 'interview'): MemberFixture {
  const baseRoot = realpathSync(
    fixture((project) => {
      project.stage = stage;
      project.versions = [];
      project.scenes = [];
      project.drafts = arr(project.drafts).filter((draft) => obj(draft).id === 'example');
      project.fix_ledger = [];
      delete project.direction_contract;
      retainSignoffs(project, (signature) => stageIndex(String(obj(signature).stage)) < stageIndex(stage));
      project.advances = arr(project.advances).filter((value) => stageIndex(String(obj(value).stage)) <= stageIndex(stage));
      for (const step of arr(obj(project.plan).steps).map(obj)) step.status = 'pending';
      for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
      for (const item of arr(obj(project.interview).waypoints).map(obj)) {
        if (['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(String(item.id))) item.guide = null;
      }
    }, 'example-numbered/example-project.json'),
  );

  const container = realpathSync(tempDir('rig-create-col-bind-'));
  const memberRoot = join(container, 'members', 'hero');
  mkdirSync(dirname(memberRoot), { recursive: true });
  cpSync(baseRoot, memberRoot, { recursive: true });

  const project = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  project.name = 'hero';

  // Extract the example's valid answers for `rig_type`, `seethrough`, and `assemble`
  // so `collection.json` holds real, schema-valid answers and `history[]`.
  const items = collectItems(project, { collection: null });
  const rigTypeItem = items.find((i) => i.id === 'rig_type')!;
  const seethroughItem = items.find((i) => i.id === 'seethrough')!;
  const assembleItem = items.find((i) => i.id === 'assemble')!;

  const stripChoice = (raw: JsonObject): JsonObject => {
    const copy = structuredClone(raw);
    delete copy.choice;
    return copy;
  };
  const collectionRigTypeAnswer = stripChoice(obj(rigTypeItem.raw));
  const collectionSeethroughGuide = stripChoice(obj(seethroughItem.raw));
  const collectionAssembleGuide: JsonObject = {
    ...stripChoice(obj(assembleItem.raw)),
    value: 'coarse',
    verbatim: 'Keep the collection default coarse.',
    asks: [
      { id: 'split_granularity', value: 'coarse' },
      { id: 'split_emphasis', value: 'as-painted' },
    ],
  };
  const historicalSeethroughGuide = {
    ...collectionSeethroughGuide,
    at: '2026-11-01T00:00:00.000Z',
    verbatim: 'Earlier collection seethrough guide.',
  };

  const collection = readTemplate('collection.json');
  collection.name = 'harbour';
  collection.title = 'Harbour Collection';
  collection.members = [{ name: 'hero', project: 'members/hero/project.json', input: null, note: null }];
  const colInterview = obj(collection.interview);
  for (const q of arr(colInterview.framing).map(obj)) {
    if (q.id === 'rig_type') {
      q.answer = collectionRigTypeAnswer;
      q.history = [];
    }
  }
  for (const w of arr(colInterview.waypoints).map(obj)) {
    if (w.id === 'seethrough') {
      w.guide = collectionSeethroughGuide;
      w.history = [historicalSeethroughGuide];
    } else if (w.id === 'assemble') {
      w.guide = collectionAssembleGuide;
      w.history = [];
    }
  }

  const collectionFile = join(container, 'collection.json');
  saveJson(collectionFile, collection);

  // Switch member's `rig_type` and `seethrough` to `basis: 'inherited'`,
  // and record a member override on `assemble` against the collection's `assemble` answer.
  rigTypeItem.record.answer = {
    basis: 'inherited',
    from: { collection: 'harbour', question: 'rig_type' },
    by: 'rig-create',
    at: '2026-11-05T00:05:00.000Z',
  };
  rigTypeItem.record.history = [];

  seethroughItem.record.guide = {
    basis: 'inherited',
    from: { collection: 'harbour', question: 'seethrough' },
    by: 'rig-create',
    at: '2026-11-05T00:05:00.000Z',
  };
  seethroughItem.record.history = [];

  const memberAssembleAnswer = obj(assembleItem.raw);
  memberAssembleAnswer.basis = 'overridden';
  memberAssembleAnswer.overrides = {
    collection: 'harbour',
    question: 'assemble',
    collection_answer_at: String(collectionAssembleGuide.at),
  };
  memberAssembleAnswer.why_verbatim = 'Hero needs finer cut around the cape clasp.';
  for (const sig of arr(project.signoffs).map(obj)) {
    const hashes = selectAnswerHashes(memberRoot, project, sig);
    if (hashes !== undefined) sig.answer_hashes = hashes;
  }
  saveJson(join(memberRoot, 'project.json'), project);

  const referenceItem = collectItems(project, { collection }).find((i) => i.id === 'reference')!;
  const refBinding = obj(obj(referenceItem.raw).choice).set as JsonObject;
  const optionSet = JSON.parse(readFileSync(join(memberRoot, String(refBinding.path)), 'utf8')) as JsonObject;
  optionSet.id = 'pending-reference';
  optionSet.drafted_at = new Date(TEST_NOW - 1000).toISOString();
  optionSet.context = optionContext(project, 'interview', Date.parse(String(optionSet.drafted_at)), memberRoot);
  const optionPath = 'evidence/interview/pending-reference.json';
  saveJson(join(memberRoot, optionPath), optionSet);
  if (stage === 'interview') {
    interviewOptionsCommand(['reference', memberRoot, '--file', optionPath], TEST_NOW);
  }

  return { container, collectionFile, memberRoot, optionPath, optionSet };
}

export function optionRequest(root: string): RecordPublicationRequest {
  return {
    root,
    record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { kind: 'option-set', questionId: 'reference', setId: 'pending-reference' },
    phase: 'inventory',
  };
}

export function planRequest(root: string): RecordPublicationRequest {
  return {
    root,
    record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { kind: 'plan' },
    phase: 'inventory',
  };
}

export function copyRetainedIsolated(input: RecordPublicationRequest): RecordPublicationRequest {
  const context = readRecordPublished(input, TEST_NOW);
  const isolatedParent = realpathSync(tempDir('rig-create-retained-'));
  const root = join(isolatedParent, 'retained');
  mkdirSync(root);
  for (const file of context.files) {
    mkdirSync(dirname(join(root, file.path)), { recursive: true });
    cpSync(join(input.root, file.path), join(root, file.path));
  }
  return { ...input, root, phase: 'retained', parts: context.parts };
}
