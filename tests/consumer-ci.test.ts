import { test, expect } from 'bun:test';
import { consumerCases, guardConsumerCoverage, skippedTestNames } from '../scripts/consumer-ci.ts';
const entries=consumerCases;
const row=entries[0]!;
const registered=entries.map(entry=>({file:entry.file,name:entry.name}));
const names=new Set(entries.map(entry=>entry.displayName));

test('scripts/consumer-ci-tests.json exclusions must exist and execute in registry check; planted missing and unrun cases refuse',()=>{
 expect(()=>guardConsumerCoverage(entries,registered,names,new Set(),'registry')).not.toThrow();
 for(const [label,registrations,passed] of [
  ['missing case',registered.slice(1),names],
  ['registry not run',registered,new Set<string>()],
 ] as const){
  expect(()=>guardConsumerCoverage(entries,registrations,passed,new Set(),'registry')).toThrow('CONSUMER_CI_COVERAGE');
  try {guardConsumerCoverage(entries,registrations,passed,new Set(),'registry');}catch(error){console.log(`Planted ${label}: ${String(error)}`);}
 }
});
test('scripts/ci-suite.ts source permits only the exact consumer skip, never its pass or any other skip',()=>{
 expect(()=>guardConsumerCoverage(entries,registered,new Set(),names,'source')).not.toThrow();
 expect(()=>guardConsumerCoverage(entries,registered,new Set([row.displayName]),names,'source')).toThrow('must SKIP');
 expect(()=>guardConsumerCoverage(entries,registered,new Set(),new Set([...names,'another test']),'source')).toThrow('unexpected source skip');
 expect(skippedTestNames(`(skip) ${row.displayName}\n(skip) ${row.displayName}`)).toEqual(new Set([row.displayName]));
});

test('registry check invokes the coverage-enforcing shard runner and verifies their joint coverage', async()=>{
 const raw=await Bun.file(new URL('../.github/workflows/registry-check.yml',import.meta.url)).text();
 type Step={run?:string;env?:Record<string,string>};
 const {jobs}=Bun.YAML.parse(raw) as {jobs:Record<string,{needs?:string;steps:Step[]}>};
 expect(jobs['registry-shards']?.steps).toContainEqual(expect.objectContaining({
  run:'bun scripts/run-registry-ci.ts',
  env:expect.objectContaining({RIG_CREATE_CI_SHARD:'${{ matrix.shard }}'}),
 }));
 expect(jobs.check?.needs).toBe('registry-shards');
 expect(jobs.check?.steps).toContainEqual(expect.objectContaining({
  run:'bun scripts/run-registry-ci.ts --verify-shards "$RUNNER_TEMP/ci-receipts"',
 }));
 const runner=await Bun.file(new URL('../scripts/run-registry-ci.ts',import.meta.url)).text();
 expect(runner).toContain("runCiSuite(root, 'registry', {}, shard)");
 expect(runner).toContain("verifyCiShards(root, 'registry', args[1]!)");
 const suite=await Bun.file(new URL('../scripts/ci-suite.ts',import.meta.url)).text();
 expect(suite).toContain("'test', '--timeout', '30000'");
});
