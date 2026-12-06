import { expect, test } from 'bun:test';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openCandidateHost } from '../src/candidate-host.ts';
import { candidateBatchPath, candidateStorage, CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { agentCall } from '../src/job-acts.ts';
import { writePrivateJson } from '../src/job-outbox.ts';
import { SOURCE_CONDITION_FLAG } from '../src/job-writer.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { candidateFixture, CANDIDATE_NOW, CANDIDATE_QUESTION, CANDIDATE_SET, CANDIDATE_SET_PATH, literalDigest } from './candidate-fixture.ts';
import { arr, obj } from './fixtures.ts';

const CANDIDATE_FIELD = 'interview.post.items[post_composition].pending_options';
const ANSWER_FIELD = 'interview.post.items[post_composition].guide';

test('#1171 candidate next offers preview beside the independent owner chat route', () => {
  const f = candidateFixture();
  const set = f.save();
  const projectPath = join(f.root, 'project.json');
  const before = readFileSync(projectPath);
  expect(existsSync(join(f.root, CANDIDATE_STORAGE_PATH))).toBe(false);

  const report = JSON.parse(nextCommand([f.root, '--json'], CANDIDATE_NOW).stdout) as NextReport;
  expect(report.effective_stage).toBe('motion');
  const moves = report.moves.filter(move => move.field === CANDIDATE_FIELD);
  const open = `rig-create candidate open ${f.root} --question ${CANDIDATE_QUESTION} --set ${CANDIDATE_SET} --reviewer '<reviewer>' --role owner`;
  const relay = `rig-create interview-answer ${CANDIDATE_QUESTION} ${f.root} --set ${set.path} --sha256 ${set.sha256}`
    + " --by '<owner>' --owner-chat '<words file>' --said-at '<ISO date>' --relayed-by '<operator>'"
    + " --pick 'post_composition=<option-id>'";
  const act = 'Open the candidate previews for this option set so the owner can look before choosing in chat. Run the first open in the background and share the preview URLs once. It runs until answered.';
  expect(moves).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'human', awaits: ANSWER_FIELD, command: null, act: expect.stringContaining('ask the owner in chat') }),
    expect.objectContaining({ role: 'human', awaits: ANSWER_FIELD, command: relay }),
    expect.objectContaining({ role: 'agent', awaits: ANSWER_FIELD, command: open, act }),
  ]));
  expect(nextCommand([f.root], CANDIDATE_NOW).stdout).toContain(`  [agent] (${CANDIDATE_FIELD} -> ${ANSWER_FIELD}) ${open}\n    ${act}`);
  expect(report.awaits).toContain(ANSWER_FIELD);
  expect(existsSync(join(f.root, CANDIDATE_STORAGE_PATH))).toBe(false);
  expect(readFileSync(projectPath)).toEqual(before);

  const words = 'Keep the proposed synthetic composition.\n';
  const wordsPath = join(f.root, 'owner-words.txt');
  writeFileSync(wordsPath, words);
  const answer = JSON.parse(interviewAnswerCommand([CANDIDATE_QUESTION, f.root,
    '--set', set.path, '--sha256', set.sha256, '--pick', 'post_composition=keep',
    '--by', 'owner', '--owner-chat', wordsPath, '--said-at', new Date(CANDIDATE_NOW).toISOString(), '--relayed-by', 'agent',
  ], CANDIDATE_NOW));
  expect(answer).toMatchObject({ owner_words: words, choice: { set, picks: [{ ask: CANDIDATE_QUESTION, option_id: 'keep' }] } });
  expect(existsSync(join(f.root, CANDIDATE_STORAGE_PATH))).toBe(false);
  expect(nextProject(f.root, CANDIDATE_NOW).moves.some(move => move.command === open)).toBe(false);
});

test.each(['bound', 'no-clip', 'stale-build', 'different-choice', 'in-frame'] as const)(
  '#1613 keyed pending placement uses only a matching current build and authored scene (%s)', variant => {
    const f = candidateFixture();
    f.write('project.json', f.project);
    const set = f.read(CANDIDATE_SET_PATH);
    set.id = 'authored-keyed-placement';
    set.drafted_at = new Date(CANDIDATE_NOW).toISOString();
    set.context = optionContext(f.project, 'post-interview', CANDIDATE_NOW, f.root);
    const keep = obj(arr(obj(arr(set.asks)[0]).options)[0]);
    const value = obj(obj(keep.fragment).compose);
    const authoredPath = 'specs/direction/keyed-pending.scene.json';
    const authored = f.read('specs/direction/compose-scene.json');
    const actor = obj(arr(authored.characters)[0]);
    actor.offset = [0, variant === 'in-frame' ? 0 : 200];
    if (variant !== 'no-clip' && variant !== 'in-frame') actor.canvas_clip = true;
    obj(value.character).offset = variant === 'different-choice' ? [0, 0] : actor.offset;
    authored.camera = { backdrop: 'backdrop', tracks: { idle: [
      { t: 0, pan: [0, 0], zoom: 1 }, { t: 4, pan: [0, 0], zoom: 1 },
    ] } };
    value.camera_scene = f.write(authoredPath, authored);
    const setPath = 'evidence/interview/authored-keyed-placement.json';
    const binding = f.write(setPath, set);
    expect(JSON.parse(interviewOptionsCommand([CANDIDATE_QUESTION, f.root, '--file', setPath], CANDIDATE_NOW))).toEqual(binding);
    if (variant === 'stale-build') appendFileSync(join(f.root, 'derived/compose-character/parts.json'), '\n');

    const before = readFileSync(join(f.root, 'project.json'));
    const sceneBefore = readFileSync(join(f.root, authoredPath));
    const report = nextProject(f.root, CANDIDATE_NOW + 1000);
    const opens = report.moves.filter(move => move.command?.startsWith('rig-create candidate open '));
    const redraft = report.moves.find(move => move.field === ANSWER_FIELD
      && move.command?.startsWith('rig-create interview-options post_composition '));
    expect(report.refusals).toEqual([]);
    if (variant === 'bound' || variant === 'no-clip') {
      expect(opens).toHaveLength(0);
      expect(report.moves.some(move => move.field === CANDIDATE_FIELD)).toBe(false);
      expect(redraft?.act).toContain(`option "keep" in ${setPath}`);
      expect(redraft?.act).toContain('bounds [0, 200, 128, 328]');
      expect(redraft?.act).toContain('bind its path and SHA-256 in fragment.compose.camera_scene');
    } else {
      expect(opens).toHaveLength(1);
      expect(report.moves.some(move => move.field === CANDIDATE_FIELD && move.role === 'human')).toBe(true);
      expect(redraft).toBeUndefined();
    }
    expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
    expect(readFileSync(join(f.root, authoredPath))).toEqual(sceneBefore);
    expect(existsSync(join(f.root, CANDIDATE_STORAGE_PATH))).toBe(false);
  },
);

async function nextWhileServing(root: string): Promise<NextReport> {
  // The subprocess leaves this process free to serve Review's strict attach probe.
  const cli = join(import.meta.dir, '../src/cli.ts');
  const script = `import { main } from ${JSON.stringify(cli)};
    process.exitCode = main(['next', ${JSON.stringify(root)}, '--json'], ${CANDIDATE_NOW});`;
  const child = Bun.spawn([process.execPath, SOURCE_CONDITION_FLAG, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  // The candidate fixture is the generated worked example, so next names its seeded publications.
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: 'generated example: publications are seeded\n' });
  return JSON.parse(stdout) as NextReport;
}

test('#1171 candidate next prints the finalized comment command with both IDs', async () => {
  const f = candidateFixture();
  const set = f.save();
  const before = readFileSync(join(f.root, 'project.json'));
  const baseline = nextProject(f.root, CANDIDATE_NOW);
  const identity = { setSha256: set.sha256, askId: CANDIDATE_QUESTION, optionId: 'keep' };
  const batch = candidateBatchPath(candidateStorage(f.root), {
    question: CANDIDATE_QUESTION, setId: CANDIDATE_SET, setSha256: set.sha256,
  });
  const row = join(batch, `option-${literalDigest(JSON.stringify([identity.askId, identity.optionId]))}`);
  const pkg = join(row, 'package');
  mkdirSync(pkg, { recursive: true, mode: 0o700 });
  const modelPath = 'skeleton.model.json';
  const build = join(import.meta.dir, 'fixtures/rig-registration/build');
  for (const file of [modelPath, 'rectangle.png']) copyFileSync(join(build, file), join(pkg, file));
  const model = { path: modelPath, sha256: literalDigest(readFileSync(join(pkg, modelPath))) };
  const packagePath = pkg.slice(f.root.length + 1);
  const take = f.write(`${packagePath}/take.json`, {
    schema: 'rig-create/candidate-take@1', clip: 'idle', duration: 0.25, loop: true, model, sceneReport: null,
  });
  const receipt = f.write(`${packagePath}/candidate.json`, {
    schema: 'rig-create/candidate-preview@1', ...identity, camera: 'unkeyed', model,
    take: { ...take, path: 'take.json' }, sceneReport: null,
  });
  f.write(`${packagePath}/review.json`, {
    schema: 'rig-review/1', id: 'candidate', revision: receipt.sha256, title: 'Synthetic candidate',
    model: model.path, direction: 'take.json',
  });
  const selector = { kind: 'candidate', ...identity, receipt: { ...receipt, path: 'candidate.json' } };
  const host = await openCandidateHost(row, { id: 'synthetic-owner', role: 'owner' });
  try {
    expect((await agentCall(host, {
      verb: 'publish', expectedGeneration: 0, idempotencyKey: 'synthetic-candidate',
      freeze: { kind: 'producer-held', holdId: 'test', record: null }, result: { path: 'review.json', selector },
    })).ok).toBe(true);
    const head = host.session.status().publication!;
    const { jobId } = host.session;
    const { publicationId, source: { sourceHash } } = head;
    writePrivateJson(join(row, 'link.json'), { url: host.ownerUrl, selector, publicationId, sourceHash });
    writePrivateJson(join(batch, 'ready.json'), { count: 1 });
    expect(await nextWhileServing(f.root)).toEqual(baseline);

    const pageId = 'candidate-page';
    const post = (path: string, body: object) => new Request(`${host.origin}/jobs/${jobId}/${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { Origin: host.origin, 'Content-Type': 'application/json', 'X-Review-Capability': host.session.hostCredentials().ui },
    });
    const displayed = await host.ports.ackDisplayed(jobId, post('ui/displayed', { publicationId, pageId, sourceHash }));
    if (!displayed.ok) throw Error(displayed.error.code);
    const saved = await host.ports.commitUIAct(jobId, post('ui/acts', {
      kind: 'comments', publicationId, pageId, displayedNonce: displayed.value.displayedNonce,
      expectedGeneration: host.session.status().generation, submissionId: 'candidate-comment',
      value: { comments: [{ text: 'Keep the synthetic framing.' }] },
    }));
    if (!saved.ok) throw Error(saved.error.code);

    const report = await nextWhileServing(f.root);
    expect(report.moves.filter(move => move.field === 'comments')).toEqual([{
      role: 'agent', field: 'comments', awaits: 'comments', act: 'Record the Review comment.',
      command: `rig-create comment ${f.root} --candidate-job ${jobId} --from-review ${saved.value.actId}`,
      runnable_command: `rig-create comment --from-review ${saved.value.actId} ${f.root} --candidate-job ${jobId}`,
    }]);
    expect(report.moves.filter(move => move.field !== 'comments')).toEqual(baseline.moves);
    expect(report.awaits).toEqual(baseline.awaits);
    expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
  } finally { host.stop(); }
});
