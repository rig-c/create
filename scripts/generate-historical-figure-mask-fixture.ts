/** Record accepted historical verdicts on intact evidence, then reproduce the three corruption controls. */
import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { checkProject } from '../tests/clock.ts';
import {
  HISTORICAL_MASK_AT, HISTORICAL_MASK_FIXTURES, historicalMaskEvidence, intactHistoricalMaskProject,
  sha, type HistoricalMaskFixture,
} from '../tests/figure-mask-fixture.ts';
import { arr, obj, version } from '../tests/fixtures.ts';
import { generatorArgs } from './generator-args.ts';

const writer = '@rig-c/create@1.27.0';
const cases = [
  { kind: 'external', receiptCode: 'EXTERNAL_RECEIPT_INVALID', figureCode: 'FIGURE_MASK_EXTERNAL_RECEIPT_INVALID' },
  { kind: 'matte', receiptCode: 'MATTE_RECEIPT_INVALID', figureCode: 'FIGURE_MASK_MATTE_RECEIPT_INVALID' },
] as const;

function generateFixture(destination: string, { kind, receiptCode, figureCode }: typeof cases[number]): HistoricalMaskFixture {
  const dir = intactHistoricalMaskProject(kind);
  const projectFile = join(dir, 'project.json');
  const review = () => Bun.spawnSync([
    'npx', '-y', writer, 'review', '1', dir, '--verdict', 'accepted', '--review', 'rig-review',
    '--by', 'user', '--at', HISTORICAL_MASK_AT, '--verbatim', 'Approve synthetic rig', '--source', 'synthetic control',
  ], {
    cwd: destination,
    env: { ...process.env, npm_config_cache: join(destination, '.npm-cache') },
    stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
  });

  const pending = readFileSync(projectFile);
  const intact = review();
  equal(intact.exitCode, 0, `${kind} intact writer: ${intact.stderr.toString()}`);
  const accepted = readFileSync(projectFile);
  const project = JSON.parse(accepted.toString('utf8')) as JsonObject;
  const writtenVersion = version(project, 1);
  const previousVerdicts = arr(version(JSON.parse(pending.toString('utf8')) as JsonObject, 1).verdicts);
  const verdicts = arr(writtenVersion.verdicts);
  deepStrictEqual(verdicts.slice(0, -1), previousVerdicts);
  equal(obj(verdicts.at(-1)).verdict, 'accepted');
  deepStrictEqual(checkProject(dir).refusals, []);
  console.log(`${kind}: intact writer exit 0; current check has 0 refusals`);

  const corruptions: HistoricalMaskFixture['corruptions'] = {};
  for (const changed of historicalMaskEvidence[kind]) {
    const file = join(dir, 'evidence/mask', changed);
    const original = readFileSync(file);
    const bytes = kind === 'matte' ? Buffer.from('changed') : Buffer.concat([original, Buffer.from('\n')]);
    writeFileSync(file, bytes);
    writeFileSync(projectFile, pending);
    const refused = review();
    const stderr = refused.stderr.toString();
    equal(refused.exitCode, 1, `${kind}/${changed} corrupted writer: ${stderr}`);
    match(stderr, new RegExp(`^rig-create: ${figureCode}:`, 'm'));
    deepStrictEqual(readFileSync(projectFile), pending, `${kind}/${changed} refusal changed project.json`);
    const codes = [receiptCode, figureCode];
    deepStrictEqual(checkProject(dir).refusals.map(f => f.code), codes);

    // The historical check/reader receives the record written before the external evidence changed.
    writeFileSync(projectFile, accepted);
    deepStrictEqual(checkProject(dir).refusals.map(f => f.code), codes);
    writeFileSync(file, original);
    corruptions[changed] = { original_sha256: sha(original), sha256: sha(bytes), base64: bytes.toString('base64') };
    console.log(`${kind} ${changed}: corrupted writer exit 1 (${figureCode}); project bytes unchanged; 2 current check refusals`);
  }
  return { writer, version: writtenVersion, derived: project.derived, corruptions };
}

if (import.meta.main) {
  const args = generatorArgs(import.meta.file, 'usage: generate-historical-figure-mask-fixture.ts <fresh directory> [--check]');
  const destination = resolve(args.destination);
  mkdirSync(destination);
  const files = cases.map(({ kind }) => `${kind}.json`);
  try {
    for (const fixtureCase of cases) {
      const snapshot = generateFixture(destination, fixtureCase);
      writeFileSync(join(destination, `${fixtureCase.kind}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
    }
  } finally {
    rmSync(join(destination, '.npm-cache'), { recursive: true, force: true });
  }
  if (args.check) {
    deepStrictEqual(readdirSync(HISTORICAL_MASK_FIXTURES).sort(), files);
    for (const file of files) {
      const generated = readFileSync(join(destination, file));
      equal(generated.equals(readFileSync(join(HISTORICAL_MASK_FIXTURES, file))), true, `${file} differs`);
    }
  } else {
    mkdirSync(HISTORICAL_MASK_FIXTURES, { recursive: true });
    for (const file of files) copyFileSync(join(destination, file), join(HISTORICAL_MASK_FIXTURES, file));
  }
  console.log(`Historical figure-mask fixtures reproduced (${files.length} files, 3 corruption controls)`);
}
