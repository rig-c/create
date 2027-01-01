import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CREATE_DOCS, DERIVED_LINK, PACKAGE_DOCS, READ_FIRST, createDocUrl, packageDocPath } from './agent-guide.ts';
import { FALLBACK_IDENTITY, INTERVIEW_DOC_URL } from './init.ts';
import { initDependencies } from './pins.ts';
import { TEMPLATES_DIR } from './templates.ts';

export const COLLECTION_GUIDE_TEMPLATE = 'collection-agent-guide.md';

export interface CollectionInitResult {
  dir: string;
  name: string;
  installed: boolean;
  installError: string | null;
  committed: string[];
  commit: string;
  fallbackIdentity: boolean;
}

export interface MemberInitResult {
  collectionDir: string;
  collection: string;
  dir: string;
  name: string;
  inherited: string[];
  own: string[];
  committed: string[];
  /** `null` when the collection folder is not a git work tree: files are written, nothing is committed. */
  commit: string | null;
  fallbackIdentity: boolean;
}

/** The collection's AGENTS.md, from templates/collection-agent-guide.md. */
export function renderCollectionGuide(): string {
  const fills: Record<string, string> = {
    COLLECTIONS_LINK: `[COLLECTIONS.md](${createDocUrl('docs/COLLECTIONS.md')})`,
    DERIVED_LINK: `[INTERVIEW.md § Derived answers](${createDocUrl(DERIVED_LINK.path, DERIVED_LINK.anchor)})`,
    READ_FIRST,
    PACKAGE_DOCS: PACKAGE_DOCS.map((doc) => `- [${doc.package} ${doc.path}](${packageDocPath(doc)}): ${doc.why}.`).join('\n'),
    CREATE_DOCS: CREATE_DOCS.map((doc) => `- [${doc.path}](${createDocUrl(doc.path)}): ${doc.why}.`).join('\n'),
  };
  const template = readFileSync(join(TEMPLATES_DIR, COLLECTION_GUIDE_TEMPLATE), 'utf8');
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (marker, key: string) => {
    const fill = fills[key];
    if (fill === undefined) throw new Error(`${COLLECTION_GUIDE_TEMPLATE}: unknown marker ${marker}`);
    return fill;
  });
}

export function describeCollectionInit(result: CollectionInitResult): string {
  const pins = Object.entries(initDependencies()).map(([pkg, version]) => `${pkg} ${version}`).join(', ');
  const lines = [
    `Created collection ${result.name} at ${result.dir}`,
    result.installed
      ? `  installed ${pins} for every member (bun.lock written)`
      : result.installError === null
        ? `  pinned ${pins} for every member; install skipped (--no-install)`
        : `  pinned ${pins}; bun install FAILED, so bun.lock is not in the first commit`,
    `  first commit ${result.commit}: ${result.committed.join(', ')}`,
  ];
  if (result.fallbackIdentity) lines.push(`  no git identity is configured; the first commit is authored as "${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>"`);
  lines.push('', 'Next:');
  let step = 1;
  if (!result.installed) lines.push(`  ${step++}. cd ${result.dir} && bun install, then commit bun.lock`);
  lines.push(`  ${step++}. put the group painting in inputs/, then start the collection parts stage: ${INTERVIEW_DOC_URL}`);
  lines.push(`  ${step++}. add members once the shared answers are given: rig-create init --member ${result.dir} <name>`);
  return lines.join('\n');
}

export function describeMemberInit(result: MemberInitResult): string {
  const lines = [
    `Created member ${result.name} of collection ${result.collection} at ${result.dir}`,
    `  inherited from the collection (${result.inherited.length}): ${result.inherited.join(', ') || 'none'}`,
    `  the member's own to answer (${result.own.length}): ${result.own.join(', ') || 'none'}`,
    result.commit === null
      ? `  ${result.collectionDir} is not a git work tree; nothing committed (written: ${result.committed.join(', ')})`
      : `  commit ${result.commit}: ${result.committed.join(', ')}`,
  ];
  if (result.fallbackIdentity) lines.push(`  no git identity is configured; the commit is authored as "${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>"`);
  lines.push('', 'Next:', `  1. interview the member on what it does not inherit: rig-create interview --check ${result.dir}`);
  return lines.join('\n');
}
