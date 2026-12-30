import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChainSeed, checkExampleChain, validateChainSteps } from '../scripts/generate-example-chain.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { stepHash } from '../src/step-hash.ts';
import { testClock } from './clock.ts';
import { hash, receipt } from './example-chain-fixture.ts';

test('a declared seed precedes its own binding consumer', () => {
  expect(() => validateChainSteps(receipt())).not.toThrow();
  const steps = receipt();
  steps.reverse();
  expect(() => validateChainSteps(steps)).toThrow('seed must precede its declared first consumer');
});

test('the real generator seed path rejects a mislabelled apply before changing the source record', () => {
  const project = readTemplate('project.json');
  const original = structuredClone(project);
  expect(() => applyChainSeed(project, 'inputs[]', [], candidate => {
    candidate.inputs = [];
    (candidate.signoffs as JsonObject[]).push({ stage: 'interview', by: 'user' });
  })).toThrow('seed changes a path outside its declared field');
  expect(project).toEqual(original);
  expect(() => applyChainSeed(project, 'inputs[]', [], candidate => {
    candidate.inputs = ['different inventory'];
  })).toThrow('written subtree differs from declared value');
  (project.plan as JsonObject).steps = [{ id: 'assemble', status: 'pending' }];
  const renamed = { id: 'camera', status: 'pending' };
  expect(() => applyChainSeed(project, 'plan.steps[camera]', renamed, candidate => {
    (candidate.plan as JsonObject).steps = [renamed];
  })).toThrow('seed changes a path outside its declared field');
});

test('status seeds on the real generator path reject backward and unsupported progress', () => {
  const project = readTemplate('project.json');
  (project.plan as JsonObject).steps = [{ id: 'assemble', status: 'done' }];
  const setStatus = (value: string): void => {
    applyChainSeed(project, 'plan.steps[assemble].status', value, candidate => {
      ((candidate.plan as JsonObject).steps as JsonObject[])[0]!.status = value;
    });
  };
  expect(() => setStatus('pending')).toThrow('status must move forward to a supported value');
  expect(() => setStatus('invented-status')).toThrow('status must move forward to a supported value');
});

test('the real generator seed path preserves the fields a plan signature bound', () => {
  const project = readTemplate('project.json');
  const step: JsonObject = { id: 'assemble', status: 'pending', bar: 'original bar', checkpoint: null };
  (project.plan as JsonObject).steps = [step];
  project.signoffs = [{ stage: 'plan-approved', step_hashes: { assemble: stepHash(step) } }];
  const changed = { ...step, bar: 'changed bar' };
  expect(() => applyChainSeed(project, 'plan.steps[assemble]', changed, candidate => {
    (candidate.plan as JsonObject).steps = [changed];
  })).toThrow('seed changes a signed plan');
  expect(() => applyChainSeed(project, 'plan.steps', [], candidate => {
    (candidate.plan as JsonObject).steps = [];
  })).toThrow('seed changes a signed plan');
  const progressed = applyChainSeed(project, 'plan.steps[assemble].status', 'done', candidate => {
    ((candidate.plan as JsonObject).steps as JsonObject[])[0]!.status = 'done';
  });
  expect(stepHash(((progressed.plan as JsonObject).steps as JsonObject[])[0]!)).toBe(stepHash(step));
});

test('a seed declares its actual consuming command and that command must run after it', () => {
  const steps = receipt();
  steps[0]!.seed!.first_consumer_command = ['rig-create', 'review-package'];
  expect(() => validateChainSteps(steps)).toThrow('seed must precede its declared first consumer');
});

test('a seed cannot change an already-bound field or byte', () => {
  const steps = receipt();
  steps.unshift({ kind: 'writer', step: 'earlier binding', command: ['rig-create'], exit: 0,
    output_sha256: hash, consumes: [], bindings: { 'plan.steps[assemble].bar': hash } });
  steps[1]!.seed!.first_consumer = 2;
  expect(() => validateChainSteps(steps)).toThrow('seed changes an already-bound field or byte');
  const inputs = receipt();
  inputs[0]!.seed!.field = 'inputs[]';
  inputs[0]!.seed!.value = [{ path: 'inputs/painting.png', sha256: hash, bytes: 8, origin: 'synthetic' }];
  inputs.unshift({ kind: 'writer', step: 'bind source', command: ['rig-create'], exit: 0,
    output_sha256: hash, consumes: [], bindings: { 'inputs[]': hash } });
  inputs[1]!.seed!.first_consumer = 2;
  expect(() => validateChainSteps(inputs)).toThrow('seed changes an already-bound field or byte');
});

test('a seed cannot set a binding record, including one nested in an allowed declaration', () => {
  const steps = receipt();
  steps[0]!.seed!.field = 'signoffs';
  expect(() => validateChainSteps(steps)).toThrow('seeded binding field');
  steps[0]!.seed!.field = 'versions[]';
  steps[0]!.seed!.value = { n: 1, review_package: { files: [] } };
  expect(() => validateChainSteps(steps)).toThrow('seeded binding field');
});

test('stage seeds are refused by the mutation path and receipt validator', () => {
  const project = readTemplate('project.json');
  expect(() => applyChainSeed(project, 'project.stage', 'parts', candidate => { candidate.stage = 'parts'; })).toThrow('unsupported seed kind');
  const steps = receipt();
  steps[0]!.seed!.field = 'project.stage';
  steps[0]!.seed!.value = 'parts';
  expect(() => validateChainSteps(steps)).toThrow('unsupported seed kind');
});

test('the ordinary check rejects an invalid seeded value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-invalid-'));
  try {
    const project = readTemplate('project.json');
    project.stage = 'invented-stage';
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project)}\n`);
    expect(() => checkExampleChain(dir, testClock.now())).toThrow('STAGE_UNKNOWN');
  } finally { rmSync(dir, { recursive: true }); }
});
