import { posix } from 'node:path';
import { spawnGitSync } from './git-spawn.ts';
import type { PublishedPartsInventory } from './job-outbox-acknowledged.ts';
import { isSha256, publicationProject } from './job-outbox-json.ts';
import { currentVersionText } from './job-outbox-version.ts';
import type { JsonObject } from './templates.ts';

export function committedPartsInventory(
  root: string, recordHash: string, versionHash: string, manifestPath: string, packagePath: string,
  hash: (bytes: string | Uint8Array) => string,
): { node: JsonObject; inventory: PublishedPartsInventory } | undefined {
  const subject = `publish: current parts ${recordHash.slice(0, 12)}`;
  const history = spawnGitSync(['log', '--no-show-signature', '--format=%H%x09%s', '--fixed-strings', `--grep=${subject}`, '--', packagePath],
    { cwd: root, encoding: 'utf8', optionalLocks: false, replaceObjects: false });
  if (history.status !== 0) return;
  const directory = posix.dirname(manifestPath);
  for (const row of history.stdout.trimEnd().split('\n')) {
    const [commit, title] = row.split('\t');
    if (!commit || !/^[a-f0-9]{40}$/.test(commit) || title !== subject) continue;
    const blob = (path: string): Buffer | undefined => {
      const shown = spawnGitSync(['show', `${commit}:./${path}`], { cwd: root, optionalLocks: false, replaceObjects: false });
      if (shown.status === 0) return shown.stdout;
    };
    const record = blob('project.json');
    if (!record || hash(record) !== recordHash) continue;
    try {
      const project = publicationProject(record) as {
        current?: { parts?: JsonObject & { files?: { path: string; sha256: string }[] } };
      };
      const version = currentVersionText(project, 'parts');
      if (version === null || hash(version) !== versionHash) continue;
      const node = project.current?.parts;
      if (!node || !Array.isArray(node.files)) continue;
      const files = node.files;
      const hashes = new Map(files.map(file => [file.path, file.sha256]));
      const packageBytes = blob(packagePath);
      if (!packageBytes || hashes.size !== files.length) continue;
      const pack = JSON.parse(packageBytes.toString('utf8')) as {
        schema?: string; id?: string; title?: string; revision?: string; references?: { type: string; path: string; label: string }[];
        producer?: { parts?: string };
      };
      if (pack.schema !== 'rig-review/1' || pack.id !== 'create' || pack.title !== 'current parts'
        || pack.revision !== recordHash.slice(0, 12) || !Array.isArray(pack.references)
        || (pack.producer !== undefined && pack.producer?.parts !== directory)) continue;
      const verifyFile = (path: string): string | undefined => {
        const sha256 = hashes.get(path);
        if (!sha256 || !isSha256(sha256)) return;
        const bytes = blob(path);
        if (bytes && hash(bytes) === sha256) return sha256;
      };
      const manifestSha = verifyFile(manifestPath);
      if (!manifestSha) continue;
      const leafRoot = `${directory}/parts/`;
      const leaves = pack.references.filter(reference => typeof reference?.path === 'string' && reference.path.startsWith(leafRoot));
      const seen = new Set<string>();
      const images: PublishedPartsInventory['images'][number][] = [];
      for (const { type, path, label } of leaves) {
        const relative = path.slice(directory.length + 1);
        const role = label === `part ${relative}` ? 'part' : label === `alternate ${relative}` ? 'alternate' : undefined;
        if (type !== 'image' || !role || !/^parts\/[^/\\\0\r\n]+\.png$/.test(relative) || seen.has(path)) break;
        const sha256 = verifyFile(path);
        if (!sha256) break;
        seen.add(path);
        images.push({ path: relative, role, sha256 });
      }
      if (!images.length || images.length !== leaves.length || files.some(file => file.path.startsWith(leafRoot)
        && file.path.endsWith('.png') && !seen.has(file.path))) continue;
      return { node, inventory: { manifest: { path: manifestPath, sha256: manifestSha }, images } };
    } catch { /* Incomplete or malformed historical bytes do not establish a display. */ }
  }
}
