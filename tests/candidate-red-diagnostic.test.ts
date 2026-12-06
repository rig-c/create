import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeCandidate, prepareCandidateScene, resolveCandidateSet } from '../src/candidate.ts';
import { shellWord } from '../src/shell-word.ts';
import { candidateFixture, CANDIDATE_NOW, CANDIDATE_QUESTION, CANDIDATE_SET } from './candidate-fixture.ts';

const blink = '[check]   FAIL  CHECK_BLINK_NO_HOLE: the eye box — 24 px show the background (see rig-parts guide CHECK_BLINK_NO_HOLE)\n';
const redTail = '[check] check: FAIL — 1 bar(s) not met\n'
  + 'compose: stopped at check; 1 bar(s) or requirement(s) not met (the composed rig and scene.json are written)\n';

async function candidateDiagnostic(stdout: string, report: 'bound' | 'unbound' | undefined, question: string = CANDIDATE_QUESTION) {
  const f = candidateFixture();
  f.save();
  const { options } = resolveCandidateSet(f.root, f.project, CANDIDATE_QUESTION, CANDIDATE_SET, CANDIDATE_NOW);
  const option = options.find(row => row.optionId === 'alternative')!;
  const row = 'scratch/candidates/preview';
  const from = `${row}/compose`;
  mkdirSync(join(f.root, from), { recursive: true });
  const snapshots = new Map<string, Buffer>();
  const scene = prepareCandidateScene(f.root, f.project, option, `${row}/camera-free.scene.json`, snapshots);
  if (report) {
    writeFileSync(join(f.root, from, 'compose-refusal.json'), JSON.stringify({
      spec: 'rig-compose-refusal/1', parts_version: '2.80.0', stage: 'check',
      scene: report === 'bound' ? scene.source : { ...scene.source, sha256: '0'.repeat(64) },
      count: 2, findings: ['CHECK_SOURCE_GRID', 'CHECK_RIGC_FAILED'].map(code => ({
        code, object: 'the check', detail: 'Parts refused.', data: null,
      })),
    }));
  }
  const spawn = Bun.spawn;
  const child = spyOn(Bun, 'spawn').mockImplementationOnce((() => spawn([
    process.execPath, '-e', `process.stdout.write(${JSON.stringify(stdout)}); process.exitCode = 1`,
  ], { stdout: 'pipe', stderr: 'inherit' })) as typeof Bun.spawn);
  const raw = spyOn(process.stderr, 'write');
  try {
    const error: unknown = await composeCandidate(f.root, f.project, from, scene, snapshots, {
      question, optionId: option.optionId,
    }).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'DIRECTION_COMPOSE_GREEN' });
    expect(raw).toHaveBeenCalledWith(Buffer.from(stdout));
    if (!(error instanceof Error)) throw Error('expected a candidate refusal');
    expect(error.message).not.toContain('For physics-only clips');
    return { message: error.message, root: f.root };
  } finally {
    raw.mockRestore();
    child.mockRestore();
  }
}

test('#1613 a completed check names the exact candidate and prints the existing redraft writer', async () => {
  const { message, root } = await candidateDiagnostic(
    '[check]   FAIL  CHECK_UNRELATED: the earlier output — ignore it (see rig-parts guide CHECK_UNRELATED)\n' + blink + redTail,
    undefined,
  );
  expect(message).toContain('Parts reported CHECK_BLINK_NO_HOLE for option "alternative".');
  expect(message).not.toContain('CHECK_UNRELATED');
  expect(message).toContain('fragment.compose.character.offset');
  expect(message.split('\n').slice(-2)).toEqual([
    `  rig-create interview-options post_composition ${shellWord(root)} --file '<option-set.json>'`,
    `  rig-create next ${shellWord(root)}`,
  ]);
});

test('#1613 a bound check refusal takes precedence over stdout', async () => {
  const { message } = await candidateDiagnostic(blink + redTail, 'bound');
  expect(message).toContain('Parts reported CHECK_SOURCE_GRID, CHECK_RIGC_FAILED for option "alternative".');
  expect(message).not.toContain('CHECK_BLINK_NO_HOLE');
});

test('#1613 an unbound report does not authorize fallback to stdout', async () => {
  const { message } = await candidateDiagnostic(blink + redTail, 'unbound');
  expect(message).toContain('Parts compose failed for option "alternative".');
  expect(message).not.toContain('CHECK_BLINK_NO_HOLE');
});

test('#1613 a partial producer transcript leaves the retry route for other questions', async () => {
  const { message } = await candidateDiagnostic(blink, undefined, 'post_timing');
  expect(message).toContain('Parts compose failed for option "alternative".');
  expect(message).toContain('Resolve the diagnostic and run candidate open again.');
  expect(message).not.toContain('CHECK_BLINK_NO_HOLE');
  expect(message).not.toContain('interview-options post_composition');
});
