import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { jobHash } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { locateParts } from '../src/parts-sections.ts';
import { generateExampleParts } from '../scripts/generate-example-parts.ts';
import { seedStoredPartsVerdictAct } from './historical-review-fixture.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { checkProject, cli, expectExit0, partsIssue, read, REFRESH_FLOW_TIMEOUT_MS, WORDS, type RefreshFixture } from './job-refresh-fixture.ts';

export function registerPartsVerdicts(test: typeof import('bun:test').test, fixture: RefreshFixture): void {
  const { preparedParts, openLegacyDraftVerdict, page } = fixture;

  test.each(['approved', 'changes-requested'] as const)('#557 one parts %s act ingests with no second approval subject', async verdictValue => {
    const root = await preparedParts();
    const opening = await openLegacyDraftVerdict(root, 'chain');
    const firstView = await page(root, opening.url, 1);
    expect(firstView.asks.map(ask => ask.subject)).toEqual([{ kind: 'parts-verdict', draftId: 'chain' }]);
    expect((firstView.head.source as JsonObject).projectHash).toBe(jobHash(readFileSync(join(root, 'project.json'))));
    const issues = verdictValue === 'changes-requested' ? [await partsIssue(root, opening.url, firstView.head)] : [];
    const verdict = await firstView.retainedVerdict('parts-verdict', { verdict: verdictValue, issues, words: WORDS });
    seedStoredPartsVerdictAct(root, verdict, { now: testClock.now(), checkProjectHash: true, checkArrival: true });
    const signatures = (read(root).signoffs as JsonObject[]).filter(row => row.stage === 'parts-review');
    if (verdictValue === 'approved') {
      expect(signatures).toHaveLength(1);
      expect(signatures[0]).toMatchObject({ stage: 'parts-review', checkpoint: null, by: 'user', draft_id: 'chain',
        verbatim: `[general]\n${WORDS}`, source: `review act ${String(verdict.jobId)}/${String(verdict.actId)}` });
      const evidence = (read(root).review_acts as JsonObject[]).at(-1)!.evidence as JsonObject;
      expect(signatures[0]!.evidence).toEqual({ ...evidence,
        kind: 'parts-verdict', spec: verdict.schema });
      expect(signatures[0]!.structure).toEqual({ path: 'evidence/structure-chain.json', sha256: jobHash(readFileSync(join(root, 'evidence/structure-chain.json'))) });
      expect(nextProject(root, testClock.now()).moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'parts-review')).toBe(false);
      expect(checkProject(root).refusals.map(row => row.code)).toEqual([]);
      const saved = readFileSync(join(root, 'project.json'));
      seedStoredPartsVerdictAct(root, verdict, { now: testClock.now(), checkProjectHash: true, checkArrival: true });
      expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
      expectExit0(await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']));
      expect((await page(root, opening.url, 0)).asks).toEqual([]);
    } else {
      expect(signatures).toEqual([]);
      expect(nextProject(root, testClock.now()).moves.some(move => move.command?.startsWith('rig-create advance rigging '))).toBe(false);
    }
  }, REFRESH_FLOW_TIMEOUT_MS);
}

interface RetouchRaster { width: number; height: number; data: Uint8ClampedArray }
interface RetouchPng {
  readPng(path: string): RetouchRaster;
  encodePngBytes(image: RetouchRaster): Uint8Array;
}

async function produceRetouch(root: string, parts: string, id: string): Promise<{ args: string[]; input: string; sha256: string }> {
  const relative = `derived/drafts/${id}`;
  const target = join(root, relative);
  mkdirSync(target, { recursive: true });
  generateExampleParts(join(target, 'producer'));
  expect(jobHash(readFileSync(join(target, 'producer/painting.png')))).toBe(jobHash(readFileSync(join(root, 'inputs/painting.png'))));
  const png = await import(pathToFileURL(join(parts, 'src/raster/png.ts')).href) as RetouchPng;
  const baseline = join(target, 'producer/assembled/rig/parts/torso.png');
  const before = readFileSync(baseline);
  const image = png.readPng(baseline);
  const edited = { ...image, data: new Uint8ClampedArray(image.data) };
  let pixel = 0;
  while (pixel < edited.data.length && edited.data[pixel + 3]! <= 8) pixel += 4;
  expect(pixel).toBeLessThan(edited.data.length);
  // Change an opaque edge colour, leaving geometry and the one-pixel floor control explicit.
  edited.data[pixel] = edited.data[pixel]! < 128 ? edited.data[pixel]! + 64 : edited.data[pixel]! - 64;
  const bytes = png.encodePngBytes(edited);
  const sha256 = jobHash(bytes);
  expect(sha256).not.toBe(jobHash(before));
  mkdirSync(join(target, 'edits'));
  writeFileSync(join(target, 'edits/torso.png'), bytes);
  const decoded = png.readPng(join(target, 'edits/torso.png'));
  expect(decoded.data[pixel]).toBe(edited.data[pixel]);
  expect([decoded.width, decoded.height]).toEqual([image.width, image.height]);
  const config = JSON.parse(readFileSync(join(root, 'derived/drafts/chain/config.json'), 'utf8')) as JsonObject;
  config.seethrough = (JSON.parse(readFileSync(join(target, 'producer/config.json'), 'utf8')) as JsonObject).seethrough!;
  const receipt = { part: 'torso', file: 'torso.png', from_sha256: jobHash(before), sha256,
    editor: 'Synthetic script: change one opaque edge pixel against the painting reference' };
  (config.assemble as JsonObject).edited_parts = { dir: 'edits', receipts: [receipt] };
  writeFileSync(join(target, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  cpSync(join(root, 'derived/drafts/chain/interview-requirements.json'), join(target, 'interview-requirements.json'));
  // The rig output is a retained synthetic fixture; this test claims the real assemble edit route, not a rig rebuild.
  cpSync(join(root, 'derived/drafts/chain/out'), join(target, 'out'), { recursive: true });
  const args = ['assemble', '--source', join(target, 'producer/painting.png'), '--full', join(target, 'producer/layers'),
    '--config', join(target, 'config.json'), '--out', join(target, 'build')];
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(parts, 'cli.ts'), ...args],
    { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ exit, stdout, stderr }).toMatchObject({ exit: 0 });
  expect(readFileSync(join(target, 'build/rig/parts/torso.png'))).toEqual(Buffer.from(bytes));
  const manifest = JSON.parse(readFileSync(join(target, 'build/rig/parts.json'), 'utf8')) as JsonObject;
  const torso = (manifest.parts as JsonObject[]).find(part => part.name === 'torso')!;
  expect((torso.provenance as JsonObject).edited_part).toMatchObject({ receipt, changed_px: 1 });
  return { args: [id, root, '--config', `${relative}/config.json`, '--parts', `${relative}/build/rig`, '--from', `${relative}/out`, '--json'],
    input: `${relative}/edits/torso.png`, sha256 };
}

function retouchArgs(command: string): string[] {
  const words: string[] = [];
  let word = '', quote = '', started = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote) { if (char === quote) quote = ''; else word += char; started = true; }
    else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (char === '\\') { word += command[++i]!; started = true; }
    else if (/\s/.test(char)) { if (started) { words.push(word); word = ''; started = false; } }
    else { word += char; started = true; }
  }
  expect(quote).toBe('');
  if (started) words.push(word);
  return words;
}

export function registerPartsRetouch(test: typeof import('bun:test').test, fixture: RefreshFixture): void {
  const { preparedParts, openLegacyDraftVerdict, page } = fixture;

  test('#557 retained parts feedback leads to a real edited draft with independently bound reports', async () => {
    const root = await preparedParts();
    const id = 'retouched';
    const parts = realpathSync(locateParts(root)!);
    const scrub = (text: string) => text.replaceAll(root, '<synthetic>');
    const trace = (step: string): NextReport => {
      // This flow checks project moves. The in-process Review host cannot
      // answer a synchronous standing-acts probe while next is reading.
      const report = nextProject(root, testClock.now());
      console.log('RETOUCH_NEXT', step, scrub(JSON.stringify(report, null, 2)));
      return report;
    };
    const run = async (args: string[]) => {
      const result = await cli(root, args);
      console.log('RETOUCH_COMMAND',
        scrub(JSON.stringify({ argv: ['rig-create', ...args], ...result })));
      expectExit0(result);
      return result;
    };
    const initial = read(root);
    const signoffCount = (initial.signoffs as JsonObject[]).length;
    const advances = structuredClone(initial.advances);
    const entry = (initial.advances as JsonObject[]).find(move => move.from_stage === 'parts' && move.stage === 'parts-review')!;
    const entryReport = (entry.parts_check as JsonObject).path as string;
    const oldReport = readFileSync(join(root, entryReport));
    const oldStructure = readFileSync(join(root, 'evidence/structure-chain.json'));
    const oldDiff = readFileSync(join(root, 'evidence/diff-components.json'));
    const oldDraft = structuredClone((initial.drafts as JsonObject[])[0]!);
    trace('ready-original');
    const opening = await openLegacyDraftVerdict(root, 'chain');
    const firstView = await page(root, opening.url, 1);
    const bounced = await firstView.retainedVerdict('parts-verdict', { verdict: 'changes-requested',
      issues: [await partsIssue(root, opening.url, firstView.head)], words: 'Retouch the synthetic edge.' });
    trace('owner-changes-requested');
    seedStoredPartsVerdictAct(root, bounced, { now: testClock.now(), checkProjectHash: true, checkArrival: true });
    trace('changes-requested-ingested');
    expect(read(root).stage).toBe('parts-review');
    expect((read(root).signoffs as JsonObject[]).length).toBe(signoffCount);
    const retouch = await produceRetouch(root, parts, id);
    trace('edited-pixels-and-receipt-produced');
    expect(seedRetainedDraft(retouch.args, testClock.now()).exit).toBe(0);
    console.log('RETOUCH_PREFLIGHT', 'new edited_parts draft registered at parts-review without reopening');
    const registered = read(root);
    const fresh = (registered.drafts as JsonObject[]).find(draft => draft.id === id)!;
    expect(fresh.config_inputs as JsonObject[]).toContainEqual({ path: retouch.input, sha256: retouch.sha256 });
    expect((fresh.parts as JsonObject).files as JsonObject[]).toContainEqual({ path: `derived/drafts/${id}/build/rig/parts/torso.png`, sha256: retouch.sha256 });
    expect(registered.stage).toBe('parts-review');
    expect(registered.advances).toEqual(advances);
    let pending = trace('new-draft-registered');
    let structurePath = '';
    for (const prefix of ['rig-parts check-parts', 'rig-create structure-snapshot', 'rig-parts diff-components', 'rig-create diff-classes']) {
      expect(pending.moves.some(move => move.awaits === `review_acts[kind=parts-verdict,draft_id=${id}]`)).toBe(false);
      const move = pending.moves.find(move => move.command?.startsWith(prefix));
      expect(move, `EXPECTED_NEXT_HINT: ${prefix}`).toBeDefined();
      const argv = retouchArgs(move!.command!);
      if (prefix === 'rig-create structure-snapshot') structurePath = move!.awaits;
      if (argv[0] === 'rig-create') await run(argv.slice(1));
      else {
        const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(parts, 'cli.ts'), ...argv.slice(1)],
          { cwd: root, stdout: 'pipe', stderr: 'pipe' });
        const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        console.log('RETOUCH_PRODUCER', scrub(JSON.stringify({ argv, exit, stdout, stderr })));
        expectExit0({ stdout, stderr, exit });
      }
      expect(read(root).stage).toBe('parts-review');
      expect(readFileSync(join(root, entryReport))).toEqual(oldReport);
      pending = trace(prefix);
    }
    const ready = read(root);
    const diffMap = ready.diff_map as JsonObject;
    const report = diffMap.report as JsonObject;
    expect(report.path).not.toBe('evidence/diff-components.json');
    const currentDiff = JSON.parse(readFileSync(join(root, String(report.path)), 'utf8')) as JsonObject;
    expect(report.sha256).toBe(jobHash(readFileSync(join(root, String(report.path)))));
    expect((currentDiff.stack as JsonObject).sha256).toBe(jobHash(readFileSync(join(root, `derived/drafts/${id}/build/render/recomposite_rig.png`))));
    expect((currentDiff.stack as JsonObject).sha256).not.toBe((JSON.parse(oldDiff.toString()) as { stack: JsonObject }).stack.sha256);
    expect(pending.moves.find(move => move.awaits === `review_acts[kind=parts-verdict,draft_id=${id}]`)).toMatchObject({
      role: 'human',
      command: null,
      act: expect.stringContaining('NUMBERED_ACT_RETIRED'),
    });
    expect(ready.stage).toBe('parts-review');
    expect(ready.advances).toEqual(advances);
    expect((ready.drafts as JsonObject[])[0]).toEqual(oldDraft);
    expect((ready.signoffs as JsonObject[]).length).toBe(signoffCount);
    expect(structurePath).not.toBe('evidence/structure-chain.json');
    expect(readFileSync(join(root, structurePath)).length).toBeGreaterThan(0);
    expect(ready.reopens).toEqual(initial.reopens);
    expect(readFileSync(join(root, 'evidence/structure-chain.json'))).toEqual(oldStructure);
    expect(readFileSync(join(root, 'evidence/diff-components.json'))).toEqual(oldDiff);
    expect(readFileSync(join(root, entryReport))).toEqual(oldReport);
  }, 60_000);
}
