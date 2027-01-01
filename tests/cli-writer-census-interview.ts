import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';
import { CLOCKED_CLI, run, type Repo, assertCleanSharedPaths, type Census } from './cli-writer-census-fixture.ts';

export async function exerciseInterview(census: Census, env: Record<string, string>) {
  const { nextIso, runCli, exercise, now } = census;
  // Verify `init` itself leaves a clean shared tree, and read-only commands keep shared paths clean.
  const initDir = join(tempDir(), 'census-init');
  const initRes = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', initDir, '--no-install'], tempDir(), env);
  expect(initRes.code).toBe(0);
  const initRepo: Repo = { dir: initDir, env };
  assertCleanSharedPaths(initRepo, 'init', false);
  for (const ro of [['intake', initDir], ['next', initDir], ['history', initDir]] as const) {
    runCli(initRepo, ...ro);
    assertCleanSharedPaths(initRepo, ro[0], false);
  }

  // Exercise input, owner-language, plan (propose/feedback/add/revise/remove/replace/bar-amend), interview-decision, interview-options, interview-answer on initRepo
  writeFileSync(join(initDir, 'inputs/painting.png'), readFileSync(join(import.meta.dir, '../templates/example-current/inputs/painting.png')));
  await exercise('input', initRepo, () => {
    runCli(initRepo, 'input', 'add', 'inputs/painting.png', initDir, '--origin', 'census source');
    runCli(initRepo, 'input', 'painting', 'inputs/painting.png', initDir);
  })();

  await exercise('owner-language', initRepo, () => {
    runCli(initRepo, 'owner-language', 'set', 'en', initDir);
  })();

  mkdirSync(join(initDir, 'plans'), { recursive: true });
  mkdirSync(join(initDir, 'scratch'), { recursive: true });
  writeFileSync(join(initDir, 'plans/parts.md'), 'Build a standing idle character. Use core projection.\n');
  writeFileSync(join(initDir, 'scratch/fb.txt'), 'Keep outlines crisp.\n');
  writeFileSync(join(initDir, 'scratch/reason.txt'), 'Follow plan.\n');
  writeFileSync(join(initDir, 'scratch/val.json'), '"character.idle"\n');
  writeFileSync(join(initDir, 'scratch/quote.txt'), 'Build a standing idle character.');
  writeFileSync(join(initDir, 'scratch/assemble.json'), '{"project":"core"}\n');
  writeFileSync(join(initDir, 'scratch/assemble-quote.txt'), 'Use core projection.');

  runCli(initRepo, 'plan', 'propose', 'parts', initDir, '--file', 'plans/parts.md', '--by', 'agent');
  const saidAt = new Date(now()).toISOString();
  assertCleanSharedPaths(initRepo, 'plan propose', true);

  await exercise('interview-decision', initRepo, () => {
    runCli(initRepo, 'interview-decision', 'rig_type', initDir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt', '--value-file', 'scratch/val.json', '--plan-quote-file', 'scratch/quote.txt');
    runCli(initRepo, 'interview-decision', 'assemble', initDir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt', '--value-file', 'scratch/assemble.json', '--plan-quote-file', 'scratch/assemble-quote.txt');
  })();

  await exercise('plan', initRepo, () => {
    runCli(initRepo, 'plan', 'feedback', 'parts', initDir, '--words-file', 'scratch/fb.txt', '--by', 'owner', '--said-at', saidAt, '--relayed-by', 'agent');
    runCli(initRepo, 'plan', 'add', 'assemble', initDir, '--by', 'agent', '--phase', 'rig', '--order', '1', '--does', 'Assemble parts.', '--produces', 'Parts output.', '--rests-on', 'assemble', '--bar', 'Parts check exits with <= 0 refusals.');
    runCli(initRepo, 'plan', 'revise', 'assemble', initDir, '--by', 'agent', '--does', 'Assemble parts cleanly.');
    runCli(initRepo, 'plan', 'replace', 'assemble', initDir, '--by', 'agent', '--phase', 'rig', '--order', '1', '--does', 'Assemble parts v2.', '--produces', 'Parts output.', '--rests-on', 'assemble', '--bar', 'Parts check exits with <= 0 refusals.');
    writeFileSync(join(initDir, 'scratch/bar-words.txt'), 'Keep parts check refusals = 0.\n');
    writeFileSync(join(initDir, 'scratch/bar-text.txt'), 'Parts check exits with refusals = 0.');
    runCli(initRepo, 'plan', 'bar-amend', 'assemble', initDir, '--by', 'operator', '--reason-file', 'scratch/reason.txt', '--quote-file', 'scratch/bar-words.txt', '--bar-file', 'scratch/bar-text.txt');
    runCli(initRepo, 'plan', 'add', 'seethrough', initDir, '--by', 'agent', '--phase', 'rig', '--order', '2', '--does', 'Temp.', '--produces', 'Temp.', '--rests-on', 'seethrough', '--bar', 'Parts check exits with <= 0 refusals.');
    runCli(initRepo, 'plan', 'remove', 'seethrough', initDir, '--by', 'agent');
  })();

  const projNow = JSON.parse(readFileSync(join(initDir, 'project.json'), 'utf8')) as JsonObject;
  const optSet = {
    schema: OPTIONS_SPEC,
    id: 'census-rig-type',
    question: 'rig_type',
    stage: 'interview',
    drafted_by: 'agent',
    drafted_at: new Date(now() + 500).toISOString(),
    context: optionContext(projNow, 'interview', now() + 500, initDir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'rig_type',
      prompt: 'Choose rig type.',
      options: [
        { id: 'idle', kind: 'value', label: 'Idle', effect: 'Standing idle.', fragment: 'character.idle', recommended: true, reason: 'Default.' },
        { id: 'bust', kind: 'value', label: 'Bust', effect: 'Bust idle.', fragment: 'character.bust', recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Auto.', recommended: false },
      ],
    }],
  };
  mkdirSync(join(initDir, 'evidence/interview'), { recursive: true });
  const optBytes = `${JSON.stringify(optSet, null, 2)}\n`;
  writeFileSync(join(initDir, 'evidence/interview/rig_type.json'), optBytes);

  await exercise('interview-options', initRepo, () => {
    runCli(initRepo, 'interview-options', 'rig_type', initDir, '--file', 'evidence/interview/rig_type.json');
  })();

  writeFileSync(join(initDir, 'scratch/pick.txt'), 'Choose character.idle.\n');
  await exercise('interview-answer', initRepo, () => {
    runCli(initRepo, 'interview-answer', 'rig_type', initDir, '--set', 'evidence/interview/rig_type.json', '--sha256', sha256(Buffer.from(optBytes)), '--pick', 'rig_type=idle', '--by', 'owner', '--owner-chat', 'scratch/pick.txt', '--said-at', new Date(now()).toISOString(), '--relayed-by', 'agent');
  })();
  return initRepo;
}
