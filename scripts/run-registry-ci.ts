import { resolve } from 'node:path';
import { readCiShard, runCiSuite, verifyCiShards, writeCiShardReceipt } from './ci-suite.ts';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
if (args[0] === '--verify-shards' && args.length === 2) {
  verifyCiShards(root, 'registry', args[1]!);
} else if (args.length === 0) {
  const shard = readCiShard(root, 'registry');
  const result = runCiSuite(root, 'registry', {}, shard);
  if (shard && result.coverage) writeCiShardReceipt('registry', shard, result.coverage);
  process.exitCode = result.exitCode;
} else {
  throw new Error('Usage: bun scripts/run-registry-ci.ts [--verify-shards <receipts directory>]');
}
