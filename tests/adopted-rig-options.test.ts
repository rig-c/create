import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { optionContext, sha256 } from '../src/choices.ts';
import { interviewCommand } from '../src/interview.ts';
import { currentAdvanceOutputFinding } from '../src/job-advance.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { sorted } from '../src/step-hash.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, obj, registerChainBackground } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const originalSet = 'evidence/interview/post_composition.json';
const newSet = 'evidence/interview/post_composition-adopted.json';

function adoptedProject() {
  const dir = join(tempDir('adopted-rig-options-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/4-direction-post'), dir, { recursive: true });
  const projectFile = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  const rig = JSON.parse(recordCommand(['rig', dir, '--adopt', '--json'], EXAMPLE_NOW).stdout!) as JsonObject;
  expect(rig.adopted).toEqual({ version: 1 });
  registerChainBackground(dir, EXAMPLE_NOW);
  const draft = JSON.parse(readFileSync(join(dir, originalSet), 'utf8')) as JsonObject;
  const context = { kind: 'adopted-rig', target: { subject: 'current.rig', record_sha256: sha256(Buffer.from(JSON.stringify(sorted(rig)))),
    files_sha256: rig.files_sha256! } };
  const bytes = Buffer.from(JSON.stringify({ ...draft, id: 'post-composition-adopted', drafted_at: new Date(EXAMPLE_NOW).toISOString(), context }));
  writeFileSync(join(dir, newSet), bytes);
  return { dir, rig, context, projectFile, read, binding: { path: newSet, sha256: sha256(bytes) } };
}

test('#1127 registers fresh post-composition options against the adopted rig', () => {
  const { dir, read, binding, context } = adoptedProject();
  const signoffs = read().signoffs;
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', newSet], EXAMPLE_NOW))).toEqual(binding);
  expect(optionContext(read(), 'post-interview', EXAMPLE_NOW, dir)).toEqual(context);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW }).refusals).toEqual([]);
  const signoffIndex = arr(signoffs).findIndex(raw => obj(raw).stage === 'post-interview');
  const stale = { code: 'SIGNOFF_ANSWERS_STALE', path: `signoffs[${signoffIndex}].answer_hashes[post_composition]` };
  const composition = (project: JsonObject) => collectItems(project, { collection: null }).find(item => item.id === 'post_composition')!;
  const inPlace = read();
  obj(composition(inPlace).raw).verbatim += ' Altered.';
  expect(checkProject(dir, inPlace, { now: EXAMPLE_NOW }).refusals).toContainEqual(expect.objectContaining(stale));

  const words = join(dir, 'owner-words.txt');
  writeFileSync(words, 'Use the synthetic composition.\n');
  interviewAnswerCommand(['post_composition', dir, '--set', newSet, '--sha256', binding.sha256,
    '--pick', 'post_composition=keep', '--by', 'user', '--owner-chat', words,
    '--said-at', new Date(EXAMPLE_NOW).toISOString(), '--relayed-by', 'operator'], EXAMPLE_NOW + 1_000);
  const project = read();
  expect(project.signoffs).toEqual(signoffs);
  const item = collectItems(project, { collection: null }).find(item => item.id === 'post_composition');
  expect(item?.raw).toMatchObject({ choice: { set: binding } });
  const now = EXAMPLE_NOW + 1_000;
  expect(interviewCommand(['--check', dir, '--json'], now).exit).toBe(0);
  expect(nextProject(dir, now).refusals).toEqual([]);

  const numbered = structuredClone(project);
  delete numbered.current;
  expect(checkProject(dir, numbered, { now }).refusals).toContainEqual(expect.objectContaining(stale));

  const tampered = structuredClone(project);
  obj(arr(composition(tampered).record.history).at(-1)).verbatim += ' Altered.';
  expect(checkProject(dir, tampered, { now }).refusals).toContainEqual(expect.objectContaining(stale));
});

test.each(['files', 'built_from'] as const)('#1127 rejects changed adopted rig %s before writing', field => {
  const { dir, rig, projectFile, read } = adoptedProject();
  expect(currentAdvanceOutputFinding(dir, read(), 'rig-review')).toBeUndefined();
  const before = readFileSync(projectFile);
  const binding = (rig[field] as JsonObject[])[0]!;
  const file = join(dir, String(binding.path));
  writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('\n')]));
  expect(currentAdvanceOutputFinding(dir, read(), 'rig-review')).toMatchObject({ path: 'current.rig' });
  expect(() => interviewOptionsCommand(['post_composition', dir, '--file', newSet], EXAMPLE_NOW))
    .toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_STALE',
      message: expect.stringMatching(new RegExp(`${String(binding.path)}.*adopted-rig`)),
    }));
  expect(readFileSync(projectFile)).toEqual(before);
});

test('#1150 registers an adopted-rig post option set from next with no hand-computed hash and names adopted-rig on stale contexts', () => {
  const dir = join(tempDir('adopted-rig-next-context-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/4-direction-post'), dir, { recursive: true });
  const projectFile = join(dir, 'project.json');
  expect(recordCommand(['rig', dir, '--adopt', '--json'], EXAMPLE_NOW).exit).toBe(0);

  const jsonReport = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
  const textReport = nextCommand([dir], EXAMPLE_NOW).stdout;
  const fromNext = jsonReport.post_option_context!;
  expect(fromNext).toMatchObject({ kind: 'adopted-rig', target: { subject: 'current.rig' } });
  expect(textReport).not.toContain(JSON.stringify(fromNext));

  const draft = JSON.parse(readFileSync(join(dir, originalSet), 'utf8')) as JsonObject;
  const before = readFileSync(projectFile);
  expect(fromNext).toEqual(optionContext(JSON.parse(before.toString('utf8')), 'post-interview', EXAMPLE_NOW, dir));

  // A copied numbered {kind: "rig"} set refuses INTERVIEW_OPTIONS_STALE and names adopted-rig.
  const numberedSet = 'evidence/interview/post_composition-numbered-stale.json';
  writeFileSync(join(dir, numberedSet), JSON.stringify({
    ...draft, id: 'post-composition-numbered-stale', drafted_at: new Date(EXAMPLE_NOW).toISOString(),
  }));
  expect(() => interviewOptionsCommand(['post_composition', dir, '--file', numberedSet], EXAMPLE_NOW))
    .toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_STALE',
      message: expect.stringContaining('adopted-rig'),
    }));
  expect(readFileSync(projectFile)).toEqual(before);

  // A mismatched context kind (current-rig on an adopted rig) also refuses INTERVIEW_OPTIONS_STALE naming adopted-rig.
  const wrongKindSet = 'evidence/interview/post_composition-wrong-kind.json';
  writeFileSync(join(dir, wrongKindSet), JSON.stringify({
    ...draft, id: 'post-composition-wrong-kind', drafted_at: new Date(EXAMPLE_NOW).toISOString(),
    context: { ...fromNext, kind: 'current-rig' },
  }));
  expect(() => interviewOptionsCommand(['post_composition', dir, '--file', wrongKindSet], EXAMPLE_NOW))
    .toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_STALE',
      message: expect.stringContaining('adopted-rig'),
    }));
  expect(readFileSync(projectFile)).toEqual(before);

  // Registering with the context from next --json needs no hand-computed hash.
  writeFileSync(join(dir, newSet), JSON.stringify({
    ...draft, id: 'post-composition-from-next', drafted_at: new Date(EXAMPLE_NOW).toISOString(), context: fromNext,
  }));
  const registered = JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', newSet], EXAMPLE_NOW)) as { path: string; sha256: string };
  expect(registered.path).toBe(newSet);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW }).refusals).toEqual([]);

  // If the adopted rig record advances later, next's refusal remedy names adopted-rig.
  const advanced = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  obj(obj(advanced.current).rig).at = new Date(EXAMPLE_NOW + 5_000).toISOString();
  writeFileSync(projectFile, `${JSON.stringify(advanced, null, 2)}\n`);
  const staleNext = nextProject(dir, EXAMPLE_NOW + 5_000);
  expect(staleNext.refusals).toContainEqual(expect.objectContaining({
    code: 'INTERVIEW_OPTIONS_STALE',
    field: 'interview.post.items[post_composition].guide.pending_options',
    fix: expect.stringContaining('adopted-rig'),
  }));
  const staleText = nextCommand([dir], EXAMPLE_NOW + 5_000).stdout;
  expect(staleText.match(/^    rig-create next .+ --json$/gm)).toHaveLength(1);
});
