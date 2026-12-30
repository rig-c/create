import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, readdirSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { Refusal } from '../src/refusal.ts';
import { stageIndex } from '../src/stages.ts';
import { fixture, retainSignoffs, obj, arr } from './fixtures.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';
import { type JsonObject } from '../src/templates.ts';

export function save(root: string, project: JsonObject): void {
  writeFileSync(join(root, 'project.json'), JSON.stringify(project, null, 2) + '\n');
}

export function pending(stage = 'interview') {
  const root = realpathSync(fixture(project => {
    project.stage = stage;
    project.versions = [];
    project.scenes = [];
    // Rewind the narrative's later ledger row and the draft recorded for it with the versions.
    project.drafts = arr(project.drafts).filter(draft => obj(draft).id === 'example');
    project.fix_ledger = [];
    delete project.direction_contract;
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex(stage));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex(stage));
    for (const step of arr(obj(project.plan).steps).map(obj)) step.status = 'pending';
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    for (const item of arr(obj(project.interview).waypoints).map(obj)) {
      if (['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(String(item.id))) item.guide = null;
    }
  }, 'example-numbered/example-project.json'));
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const item = collectItems(project, { collection: null }).find(item => item.id === 'reference')!;
  const binding = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8')) as JsonObject;
  set.id = 'pending-reference';
  set.drafted_at = new Date(TEST_NOW - 1000).toISOString();
  set.context = optionContext(project, 'interview', Date.parse(String(set.drafted_at)), root);
  const path = 'evidence/interview/pending-reference.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  if (stage === 'interview') interviewOptionsCommand(['reference', root, '--file', path], TEST_NOW);
  return { root, path, set };
}

export function request(root: string): RecordPublicationRequest {
  return { root, record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { kind: 'option-set', questionId: 'reference', setId: 'pending-reference' }, phase: 'inventory' };
}

export function snapshot(root: string): unknown[] {
  const directory = lstatSync(root);
  return [directory.mode, directory.mtimeMs, directory.ctimeMs, readdirSync(root).sort().map(name => {
    const path = join(root, name);
    const stat = lstatSync(path);
    return [name, stat.mode, stat.mtimeMs, stat.ctimeMs, stat.isDirectory() ? snapshot(path) : jobHash(readFileSync(path))];
  })];
}

export function rejectsUnchanged(input: RecordPublicationRequest, code = 'JOB_RECORD_INCOMPLETE'): void {
  const before = readFileSync(join(input.root, 'project.json'));
  try {
    readRecordPublished(input, TEST_NOW);
    throw Error('reader did not refuse');
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe(code);
  }
  expect(readFileSync(join(input.root, 'project.json'))).toEqual(before);
}

export function approvalFixture(stage: string, prepare?: (project: JsonObject) => void): string {
  return realpathSync(fixture(project => {
    project.stage = stage;
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex(stage));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex(stage));
    if (stage === 'rigging-interview') {
      project.versions = [];
      project.scenes = [];
      delete project.direction_contract;
      for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    } else {
      project.versions = arr(project.versions).filter(value => obj(value).kind === 'rig');
      delete project.direction_contract;
    }
    for (const step of arr(obj(project.plan).steps).map(obj)) {
      if (stage === 'post-interview' ? step.phase === 'post' : !['seethrough', 'assemble'].includes(String(step.id))) step.status = 'pending';
    }
    prepare?.(project);
  }, 'example-numbered/example-project.json'));
}

export function retained(input: RecordPublicationRequest): RecordPublicationRequest {
  const context = readRecordPublished(input, TEST_NOW);
  const root = join(tempDir(), 'retained');
  mkdirSync(root);
  for (const file of context.files) {
    mkdirSync(dirname(join(root, file.path)), { recursive: true });
    cpSync(join(input.root, file.path), join(root, file.path));
  }
  return { ...input, root, phase: 'retained', parts: context.parts };
}

/** Build each pending set through the ordinary writer, on a synthetic current record. */
export function stageOptions(stage: string, questionId: string, prepare?: (project: JsonObject) => void): RecordPublicationRequest {
  const root = approvalFixture(stage, prepare);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const item = collectItems(project, { collection: null }).find(item => item.id === questionId)!;
  const binding = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8'));
  set.id = `pending-${questionId}`;
  set.drafted_at = new Date(TEST_NOW - 1000).toISOString();
  set.context = optionContext(project, stage, TEST_NOW - 1000, root);
  const path = `evidence/interview/${set.id}.json`;
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  interviewOptionsCommand([questionId, root, '--file', path], TEST_NOW);
  return { ...request(root), result: { kind: 'option-set', questionId, setId: set.id } };
}
