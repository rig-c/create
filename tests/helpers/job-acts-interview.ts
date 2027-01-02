import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA, parseCommentsAct } from '@rig-c/review/job-host';
import { collectItems, type Finding } from '../../src/check.ts';
import { optionContext } from '../../src/choices.ts';
import { jobPrivateRoot, readWriterBinding } from '../../src/job-outbox.ts';
import { stageIndex } from '../../src/stages.ts';
import type { Json, JsonObject } from '../../src/templates.ts';
import { testClock } from '../clock.ts';
import { arr, fixture, obj, retainSignoffs } from '../fixtures.ts';
import { page } from './job-acts-page.ts';
import { cli, expectExit0, open, read, roots, WORDS } from './job-acts-runtime.ts';

export function riggingInterviewRoot(edit?: (project: JsonObject) => void): string {
  testClock.set(Date.now());
  const root = realpathSync(fixture(project => {
    project.stage = 'rigging-interview'; project.versions = []; project.scenes = []; delete project.direction_contract;
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    for (const step of arr(obj(project.plan).steps).map(obj)) if (!['seethrough', 'assemble'].includes(String(step.id))) step.status = 'pending';
    edit?.(project);
  }, 'example-numbered/example-project.json'));
  roots.push(root);
  return root;
}

/** Register a fresh pending option set for one rigging question; returns the page value that answers it. */
export async function registerQuestion(root: string, question: string, options: { setId?: string; setupOnly?: boolean } = {}) {
  const setId = options.setId ?? `pending-acts-${question}`;
  const project = read(root); const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const retained = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(retained.path)), 'utf8')) as JsonObject;
  set.id = setId; set.drafted_at = new Date(testClock.now() - 1000).toISOString();
  set.context = optionContext(project, 'rigging-interview', testClock.now() - 1000, root);
  const path = `evidence/interview/${setId}.json`;
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  expectExit0(await cli(root, ['interview-options', question, root, '--file', path], undefined, options.setupOnly));
  const selections = (set.asks as JsonObject[]).map(ask => ({
    itemId: ask.id, optionId: obj((ask.options as JsonObject[])[0]).id, otherText: null as string | null,
  }));
  return { questionId: question, selections, note: WORDS };
}

function packJobCrops(db: Database, value: unknown): string {
  db.exec('CREATE TABLE IF NOT EXISTS job_comment_crops (sha256 TEXT PRIMARY KEY, png BLOB NOT NULL)');
  const paths = new WeakMap<object, string[]>();
  const references: [string[], string][] = [];
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    const path = key === '' ? [] : [...(paths.get(this) ?? []), key];
    if (item && typeof item === 'object') paths.set(item, path);
    if (key === 'png' && typeof item === 'string' && item.startsWith('data:image/png;base64,')
      && this.path === `comment-crops/${String(this.sha256)}.png`) {
      const sha256 = String(this.sha256);
      const bytes = Buffer.from(item.slice('data:image/png;base64,'.length), 'base64');
      db.query('INSERT OR IGNORE INTO job_comment_crops(sha256, png) VALUES(?, ?)').run(sha256, bytes);
      references.push([path, sha256]);
      return `job-crop:${sha256}`;
    }
    return item;
  });
  if (!references.length) return text;
  const packed = JSON.parse(text) as Record<string, unknown>;
  packed._jobCommentCrops = references;
  return JSON.stringify(packed);
}

interface StoredLegacyAsk {
  askId: string;
  publicationId: string;
  subject: { kind: string; questionId?: string; setId?: string };
  source: Record<string, unknown>;
  status: string;
}

interface StoredLegacyPublication {
  publication: JsonObject & { source: Record<string, unknown> };
  retained: { subjects: unknown[]; source: Record<string, unknown> };
}

interface StoredLegacyJobDoc {
  head: string | null;
  generation: number;
  reviewer: { id: string; role: string };
  publications: Record<string, StoredLegacyPublication>;
  asks: Record<string, StoredLegacyAsk>;
  acts: Record<string, unknown>;
  events: Record<string, unknown>[];
}

function unpackJobCrops(db: Database, rawDocument: string): StoredLegacyJobDoc {
  const packed = JSON.parse(rawDocument) as Record<string, unknown>;
  const references = packed._jobCommentCrops as [string[], string][] | undefined;
  if (!references) return packed as unknown as StoredLegacyJobDoc;
  delete packed._jobCommentCrops;
  for (const [path, sha256] of references) {
    let owner = packed;
    for (const key of path.slice(0, -1)) owner = owner[key] as Record<string, unknown>;
    const row = db.query<{ png: Uint8Array }, [string]>('SELECT png FROM job_comment_crops WHERE sha256 = ?').get(sha256)!;
    owner.png = `data:image/png;base64,${Buffer.from(row.png).toString('base64')}`;
  }
  return packed as unknown as StoredLegacyJobDoc;
}

export function seedLegacyPicksPage(root: string) {
  const binding = readWriterBinding(root)!;
  const dbPath = join(binding.identity.stateDir, 'jobs.sqlite');
  const updateJob = <T>(fn: (data: StoredLegacyJobDoc) => T): T => {
    const db = new Database(dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    try {
      const row = db.query<{ revision: number; document: string }, [string]>(
        'SELECT revision, document FROM jobs WHERE job_id = ?',
      ).get(binding.jobId)!;
      const data = unpackJobCrops(db, row.document);
      const out = fn(data);
      const encoded = packJobCrops(db, data);
      db.query('UPDATE jobs SET revision = ?, document = ? WHERE job_id = ?')
        .run(row.revision + 1, encoded, binding.jobId);
      return out;
    } finally {
      db.close();
    }
  };
  const { head, asks } = updateJob(data => {
    const publicationId = String(data.head);
    const stored = data.publications[publicationId]!;
    const selection = stored.retained.source.selection as { questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
    const sets = selection.sets ?? [{ questionId: selection.questionId, setId: selection.setId }];
    const subjects = sets.map(set => ({ kind: 'interview-picks' as const, questionId: set.questionId, setId: set.setId }));
    const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
    for (const name of readdirSync(ackDir)) {
      const ackPath = join(ackDir, name);
      const ack = JSON.parse(readFileSync(ackPath, 'utf8')) as JsonObject;
      if (ack.publicationId === publicationId) {
        writeFileSync(ackPath, `${JSON.stringify({ ...ack, subjects }, null, 2)}\n`, { mode: 0o600 });
      }
    }
    const createdAsks: JsonObject[] = [];
    for (const subject of subjects) {
      data.generation++;
      const askId = randomUUID();
      const ask = { askId, publicationId, subject, source: structuredClone(stored.retained.source), status: 'pending' };
      data.asks[askId] = ask;
      data.events.push({ type: 'pending', ask: structuredClone(ask), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
      createdAsks.push(ask as unknown as JsonObject);
    }
    return { head: stored.publication as JsonObject, asks: createdAsks };
  });
  return {
    head,
    asks,
    act: async (
      _subject: string,
      _kind: string,
      value: { questionId: string; selections: { itemId: unknown; optionId: unknown; otherText: string | null }[]; note: string; words?: string; comments?: unknown[] },
      extra: { askId?: unknown } = {},
    ): Promise<JsonObject> => {
      return updateJob(data => {
        const publicationId = String(head.publicationId);
        const stored = data.publications[publicationId]!;
        const ask = Object.values(data.asks).find(entry =>
          extra.askId !== undefined
            ? entry.askId === String(extra.askId)
            : entry.publicationId === publicationId && entry.subject.kind === 'interview-picks' && entry.subject.questionId === value.questionId,
        )!;
        ask.status = 'answered';
        const baseSource = structuredClone(stored.retained.source) as Record<string, unknown> & {
          selection: { kind: 'option-set'; questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
          optionSets?: { questionId: string; setId: string; optionSet: { id: string; sha256: string }; optionSetFile: { path: string; sha256: string } }[];
        };
        const row = baseSource.optionSets?.find(item => item.questionId === value.questionId);
        const actSource = row
          ? {
              ...baseSource,
              selection: { kind: 'option-set' as const, questionId: row.questionId, setId: row.setId, sets: baseSource.selection.sets },
              optionSet: { id: row.optionSet.id, sha256: row.optionSet.sha256 },
              optionSetFile: { path: row.optionSetFile.path, sha256: row.optionSetFile.sha256 },
            }
          : baseSource;
        const actAtMs = Math.max(testClock.now(), Date.now());
        testClock.set(actAtMs);
        const actId = randomUUID();
        const comments = value.comments !== undefined
          ? value.comments
          : value.words !== undefined
            ? [{ text: value.words }]
            : [];
        const act = parseCommentsAct({
          schema: JOB_COMMENTS_ACT_SCHEMA,
          actId,
          jobId: binding.jobId,
          askId: ask.askId,
          publicationId,
          authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
          at: new Date(actAtMs).toISOString(),
          kind: 'interview-picks',
          source: actSource,
          value: {
            questionId: value.questionId,
            selections: value.selections.map(sel => ({ itemId: String(sel.itemId), optionId: String(sel.optionId), otherText: sel.otherText })),
            note: value.note,
            comments,
          },
        }) as unknown as JsonObject;
        data.generation++;
        data.acts[actId] = act;
        data.events.push({ type: 'act', act: structuredClone(act), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
        return act;
      });
    },
  };
}

export async function openMotionQuestion(also: string[] = [], edit?: (project: JsonObject) => void) {
  const root = riggingInterviewRoot(edit);
  const value = await registerQuestion(root, 'motion');
  const others = [];
  for (const question of also) others.push(await registerQuestion(root, question));
  const opening = await open(root, ['--question', 'motion']);
  await page(root, opening.url, 0);
  const view = seedLegacyPicksPage(root);
  return { root, url: opening.url, view, value, others };
}

export const stalePlanStep = (id: string) => ({ code: 'PLAN_STEP_PREDATES_ANSWER', path: `plan.steps[${id}]` });

export const findingPaths = (findings: Finding[]) => findings.map(({ code, path }) => ({ code, path }));

export function ownerChatAnswerArgs(root: string, value: { questionId: string; selections: { itemId: Json; optionId: Json }[] }) {
  const binding = obj(collectItems(read(root), { collection: null }).find(item => item.id === value.questionId)!.record.pending_options);
  const words = join(root, `owner-words-${value.questionId}.txt`);
  writeFileSync(words, 'Synthetic owner chat words.\n');
  return ['interview-answer', value.questionId, root, '--set', String(binding.path), '--sha256', String(binding.sha256),
    '--by', 'user', '--owner-chat', words, '--said-at', new Date(testClock.now() - 500).toISOString(), '--relayed-by', 'synthetic-operator',
    ...value.selections.flatMap(row => ['--pick', `${String(row.itemId)}=${String(row.optionId)}`])];
}
