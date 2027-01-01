import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems, type Finding } from '../src/check.ts';
import { DEFAULT_COLLECTION_BINDING_PATH, verifyCollectionBinding, writeCollectionBinding } from '../src/collection-binding.ts';
import { readDirection } from '../src/direction.ts';
import { citedAnswerValues, composeBounds, composeInventory, readComposeRun, validateComposeDuration, validateComposeRunInputs } from '../src/direction-compose.ts';
import { committedScene, plateRegistration, pngDimensions, sceneBytes, scenePath, SCENE_SPEC, sceneRigAcceptance, validateCurrentScene, validateSceneAcceptance, validateSceneShape } from '../src/scene.ts';
import { parseAgentSceneValue, resolveAnswerValue, validateAgentPlateRegistration } from '../src/scene-authority.ts';
import { acceptsStructureDelta, isRetainedBoundPath, validateStructureSnapshot, retainedCurrentPartsStructure, STRUCTURE_SCHEMA, structureDelta } from '../src/structure.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW, testClock } from './clock.ts';
import { memberFixture } from './collection-binding-fixture.ts';
import { composeFixture } from './direction-compose-fixture.ts';
import { tempDir } from './helpers.ts';
import { sceneFixture } from './scene-fixture.ts';

afterEach(() => testClock.reset());

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const refusal = (code: string) => expect.objectContaining({ code });
const at = '2026-01-01T00:00:00Z';
const file = { path: 'plate.png', sha256: hash('plate') };
const rect = { x: 0, y: 0, width: 4, height: 4 };
const plate = {
  ...file, role: 'background', width: 4, height: 4, rect,
  registered: { kind: 'input', ref: 'inputs[0]' },
  citation: { guide: 'post_composition', asks: ['post_composition'], quote: 'keep' },
};
const scene = {
  schema: SCENE_SPEC, n: 1, frame: { space: 'rig-world-y-up', stage: rect },
  rig: {
    version: 1, model: { ...file, path: 'model.json' }, animation: { name: 'idle' },
    acceptance: { signoff: { stage: 'rig-review', checkpoint: null, at }, verdict: 'versions[0].verdicts[0]', review_package: file },
  },
  plates: [plate], layers: ['background', 'rig'],
};
const snapshot = { schema: STRUCTURE_SCHEMA, target: {}, run: {}, config: file, entries: [] };
const run = {
  spec: 'rig-compose-run/1' as const, scene: file, plate: null, plates: [],
  characters: [{ id: 'unit', build: 'rig', files: [{ ...file, path: 'check/check.json' }] }],
};

function retain(dir: string, path: string, bytes: Buffer) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
  return { path, sha256: hash(bytes) };
}

function readCommitted(bytes: Buffer) {
  const dir = tempDir();
  const ref = { n: 1, ...retain(dir, scenePath(1), bytes) };
  return committedScene(dir, { scenes: [{ ...ref, at, by: 'agent' }] }, ref);
}

function invalidUtf8(text: string): Buffer {
  const bytes = Buffer.from(text);
  const index = bytes.indexOf('plate.png');
  expect(index).toBeGreaterThan(0);
  bytes[index] = 0xff;
  return bytes;
}

test('distinct keys and valid UTF-8 survive sealed JSON reads', () => {
  const bytes = Buffer.from(JSON.stringify(scene).replace('plate.png', '배경.png'));
  expect(readCommitted(bytes)).toEqual(JSON.parse(bytes.toString()));
  expect(() => validateSceneShape(scene)).not.toThrow();
  expect(readComposeRun(Buffer.from(JSON.stringify(run)), 'run.json')).toEqual(run);
  const dir = tempDir();
  expect(retainedCurrentPartsStructure(dir, retain(dir, 'snapshot.json', Buffer.from(JSON.stringify(snapshot))))).toEqual(snapshot);
});

const corruptPath = {
  duplicate: (text: string) => Buffer.from(text.replace('"path":', '"path":"other","path":')),
  escaped: (text: string) => Buffer.from(text.replace('"path":', '"pa\\u0074h":"other","path":')),
  'invalid UTF-8': invalidUtf8,
};
for (const [name, corrupt] of Object.entries(corruptPath)) {
  test(`scene refuses ${name} path despite matching digest`, () => {
    const bytes = corrupt(JSON.stringify(scene));
    expect(() => readCommitted(bytes)).toThrow(refusal('SCENE_MALFORMED'));
  });
  test(`structure refuses ${name} path despite matching digest`, () => {
    const dir = tempDir();
    const binding = retain(dir, 'snapshot.json', corrupt(JSON.stringify(snapshot)));
    expect(() => retainedCurrentPartsStructure(dir, binding)).toThrow(refusal('STRUCTURE_DECISIONS_INVALID'));
  });
  test(`compose run refuses ${name} path`, () => {
    const bytes = corrupt(JSON.stringify(run));
    expect(() => readComposeRun(bytes, 'run.json')).toThrow(refusal('DIRECTION_COMPOSE_RUN'));
  });
}

test('a structure value cannot overflow into a non-finite declaration', () => {
  const dir = tempDir();
  const bytes = Buffer.from(JSON.stringify(snapshot).replace('[]', '[{"path":"/meshes/body","value":1e400}]'));
  const binding = retain(dir, 'snapshot.json', bytes);
  expect(() => retainedCurrentPartsStructure(dir, binding)).toThrow(refusal('STRUCTURE_DECISIONS_INVALID'));
});

test('a scene coordinate cannot overflow on decode', () => {
  const bytes = Buffer.from(JSON.stringify(scene).replace('"x":0', '"x":1e400'));
  expect(() => readCommitted(bytes)).toThrow(refusal('SCENE_MALFORMED'));
});

for (const [name, doc] of Object.entries({
  'singleton role': { ...scene, plates: [{ ...plate, role: ['background'] }] },
  'singleton registration kind': { ...scene, plates: [{ ...plate, registered: { ...plate.registered, kind: ['input'] } }] },
  'sparse layers': { ...scene, layers: new Array<string>(2) },
  'sparse citation asks': { ...scene, plates: [{ ...plate, citation: { ...plate.citation, asks: new Array<string>(1) } }] },
})) {
  test(`scene shape rejects ${name}`, () => {
    expect(() => validateSceneShape(doc)).toThrow(refusal('SCENE_MALFORMED'));
  });
}

test('a missing source cannot complete a prepared plate receipt chain', () => {
  const derived = { ...file, kind: 'prepared-input', sources: new Array<Json>(1) };
  expect(plateRegistration({ derived: [derived] }, file)).toBeNull();
});

test('invalid scene coordinates and non-string paths never authorize a plate', () => {
  for (const background of [{ path: [file.path], rect }, ...[NaN, Infinity, -Infinity].map(x => ({ path: file.path, rect: { ...rect, x } }))]) {
    expect(() => parseAgentSceneValue({ scene: { background } }, 'answer')).toThrow(refusal('SCENE_CHOICE_MISSING'));
  }
});

test('a linked parent cannot redirect a scene or structure read', () => {
  const dir = tempDir();
  const outside = tempDir();
  const binding = retain(outside, 'snapshot.json', Buffer.from(JSON.stringify(snapshot)));
  symlinkSync(outside, join(dir, 'alias'));
  const path = 'alias/snapshot.json';
  expect(() => sceneBytes(dir, path, 'SCENE_FILE_CHANGED')).toThrow(refusal('SCENE_FILE_CHANGED'));
  expect(() => retainedCurrentPartsStructure(dir, { ...binding, path })).toThrow(refusal('STRUCTURE_DECISIONS_INVALID'));
});

test('compose bounds must contain four actual numbers', () => {
  expect(composeBounds([0, 1, 2, 3])).toBe(true);
  expect(composeBounds(new Array<number>(4))).toBe(false);
});

test('matching non-finite compose clocks are still invalid', () => {
  for (const take of [NaN, Infinity, -Infinity]) {
    expect(() => validateComposeDuration('direction', {
      value: { canvas: { width: 4, height: 4 }, character: { offset: [0, 0] }, plates: [], order: [], idle_tracks: [] },
      take, sceneIdle: take,
    })).toThrow(refusal('DIRECTION_COMPOSE_DURATION'));
  }
});

test('a singleton output array cannot select a compose inventory', () => {
  const out = 'outputs/v1/compose';
  const project = { versions: [{ n: 1, kind: 'post', outputs: [{ ...file, path: out + '/model.json' }] }] };
  expect(composeInventory(project, { compose: { out } })).toHaveLength(1);
  expect(() => composeInventory(project, { compose: { out: [out] } })).toThrow(refusal('DIRECTION_COMPOSE_INVENTORY'));
});

test('a singleton guide date cannot grant structure delta authority', () => {
  const signoffs = [{ stage: 'rigging-interview', checkpoint: null, at: '2026-01-03', by: 'owner', verbatim: 'yes' }];
  const accepts = (guideAt: Json) => acceptsStructureDelta({
    signoffs, interview: { waypoints: [{ id: 'meshes', guide: { at: guideAt } }] },
  }, { at });
  expect(accepts('2026-01-02')).toBe(true);
  expect(accepts(['2026-01-02'])).toBe(false);
});

test('shadowing mesh names are distinct from missing declarations', () => {
  for (const key of ['__proto__', 'constructor', 'toString']) {
    const entry = '/meshes/' + key;
    const value = { [key]: 1 };
    const entries = [{ path: entry, value }];
    expect(structureDelta({ entries }, { meshes: { [key]: value } })).toEqual([]);
    expect(structureDelta({ entries }, { meshes: {} })).toEqual([{ entry, snapshot: value, version: null }]);
  }
});

const ambiguous = {
  duplicate: (text: string) => Buffer.from('{"schema":"wrong",' + text.slice(1)),
  escaped: (text: string) => Buffer.from('{"sche\\u006da":"wrong",' + text.slice(1)),
  'invalid UTF-8': (text: string) => invalidUtf8('{"source":"plate.png",' + text.slice(1)),
  overflow: (text: string) => Buffer.from('{"scale":1e400,' + text.slice(1)),
};

for (const [name, corrupt] of Object.entries(ambiguous)) {
  for (const source of ['project', 'collection']) {
    test(`binding refuses ${name} in ${source} before writing`, () => {
      const { memberRoot, collectionFile } = memberFixture();
      const project = join(memberRoot, 'project.json');
      const path = source === 'project' ? project : collectionFile;
      writeFileSync(path, corrupt(readFileSync(path, 'utf8')));
      const before = readFileSync(project);
      const code = source === 'project' ? 'PROJECT_JSON_INVALID' : 'COLLECTION_BINDING_NOT_A_MEMBER';
      expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW })).toThrow(refusal(code));
      expect(readFileSync(project)).toEqual(before);
      expect(existsSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH))).toBe(false);
    });
  }

  test(`bound interview refuses ${name} even with a fresh digest`, () => {
    const { memberRoot } = memberFixture();
    writeCollectionBinding(memberRoot, { now: TEST_NOW });
    const project: JsonObject = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8'));
    const path = join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH);
    const bytes = corrupt(readFileSync(path, 'utf8'));
    writeFileSync(path, bytes);
    (project.collection_binding as JsonObject).sha256 = hash(bytes);
    expect(verifyCollectionBinding(memberRoot, project).finding)
      .toMatchObject({ code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: DEFAULT_COLLECTION_BINDING_PATH });
  });
}

test('binding cannot overwrite the reserved collection record', () => {
  const { memberRoot } = memberFixture();
  const path = join(memberRoot, 'collection.json');
  writeFileSync(path, '{}');
  const before = readFileSync(join(memberRoot, 'project.json'));
  expect(() => writeCollectionBinding(memberRoot, { out: 'collection.json', now: TEST_NOW }))
    .toThrow(refusal('COLLECTION_BINDING_PATH_INVALID'));
  expect(readFileSync(path, 'utf8')).toBe('{}');
  expect(readFileSync(join(memberRoot, 'project.json'))).toEqual(before);
});

test('binding cannot follow a linked external collection', () => {
  const { memberRoot, collectionFile } = memberFixture();
  const outside = join(tempDir(), 'copy.json');
  renameSync(collectionFile, outside);
  symlinkSync(outside, collectionFile);
  const before = readFileSync(join(memberRoot, 'project.json'));
  expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW })).toThrow(refusal('COLLECTION_BINDING_NOT_A_MEMBER'));
  expect(readlinkSync(collectionFile)).toBe(outside);
  expect(readFileSync(join(memberRoot, 'project.json'))).toEqual(before);
});

test('binding rechecks project identity after waiting for the write lock', () => {
  const { memberRoot } = memberFixture();
  const project = join(memberRoot, 'project.json');
  const before = readFileSync(project);
  const outside = join(tempDir(), 'record.json');
  const beforeLock = () => {
    renameSync(project, outside);
    symlinkSync(outside, project);
  };
  expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW, hooks: { beforeLock } }))
    .toThrow(refusal('PROJECT_JSON_INVALID'));
  expect(readlinkSync(project)).toBe(outside);
  expect(readFileSync(outside)).toEqual(before);
  expect(existsSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH))).toBe(false);
});

for (const [name, options] of Object.entries({
  'non-finite clock': { now: NaN },
  'infinite lock wait': { now: TEST_NOW, waitMs: Infinity },
})) {
  test(`binding refuses ${name} before acquiring the lock`, () => {
    const { memberRoot } = memberFixture();
    const before = readFileSync(join(memberRoot, 'project.json'));
    expect(() => writeCollectionBinding(memberRoot, options)).toThrow(refusal('COLLECTION_BINDING_USAGE'));
    expect(readFileSync(join(memberRoot, 'project.json'))).toEqual(before);
  });
}

test('binding cannot write through a linked members directory', () => {
  const { memberRoot } = memberFixture();
  const linked = join(tempDir(), 'members');
  symlinkSync(dirname(memberRoot), linked);
  expect(() => writeCollectionBinding(join(linked, 'hero'), { now: TEST_NOW }))
    .toThrow(refusal('COLLECTION_BINDING_PATH_INVALID'));
  expect(existsSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH))).toBe(false);
});

test('a binding destination cannot alias another filename through UTF-8 replacement', () => {
  const { memberRoot } = memberFixture();
  const out = 'evidence/\ud800.json';
  expect(() => writeCollectionBinding(memberRoot, { out, now: TEST_NOW }))
    .toThrow(refusal('COLLECTION_BINDING_PATH_INVALID'));
  expect(existsSync(join(memberRoot, 'evidence/\ufffd.json'))).toBe(false);
});

test('binding cannot replace the live review record', () => {
  const { memberRoot } = memberFixture();
  const out = 'review-live.json';
  writeFileSync(join(memberRoot, out), '{}');
  expect(() => writeCollectionBinding(memberRoot, { out, now: TEST_NOW }))
    .toThrow(refusal('COLLECTION_BINDING_PATH_INVALID'));
  expect(readFileSync(join(memberRoot, out), 'utf8')).toBe('{}');
});

for (const [name, background] of Object.entries({
  'lone surrogate': { path: '\ud800.png', rect },
  NUL: { path: 'a\0.png', rect },
  'overflowing edge': { path: file.path, rect: { ...rect, x: 1e308, width: 1e308 } },
})) {
  test(`scene choice refuses ${name}`, () => {
    expect(() => parseAgentSceneValue({ scene: { background } }, 'guide')).toThrow(refusal('SCENE_CHOICE_MISSING'));
  });
}

for (const [name, offset, value] of [
  ['non-ASCII chunk type', 12, 0xc9484452],
  ['out-of-range width', 16, 0x80000000],
] as const) {
  test(`PNG dimensions reject ${name}`, () => {
    const bytes = readFileSync(join(import.meta.dir, '../templates/example-chain/inputs/painting.png'));
    expect(pngDimensions(bytes, file.path).width).toBeGreaterThan(0);
    bytes.writeUInt32BE(value, offset);
    expect(() => pngDimensions(bytes, file.path)).toThrow(refusal('SCENE_PLATE_DIMENSIONS'));
  });
}

test('a singleton version cannot borrow another rig acceptance', () => {
  const project = sceneFixture().load();
  const acceptance = sceneRigAcceptance(project, 1);
  expect(() => validateSceneAcceptance(project, { version: [1], acceptance })).toThrow(refusal('SCENE_RIG_STALE'));
});

for (const defect of ['ambiguous assembly', 'non-string label', 'duplicate decision', 'sparse decision', 'conflicting decision']) {
  test(`scene authority refuses ${defect} with matching choice bytes`, () => {
    const f = sceneFixture();
    const answer = collectItems(f.load(), { collection: null }).find(row => row.id === 'post_composition')!.raw as JsonObject;
    const choice = answer.choice as JsonObject;
    const path = String((choice.set as JsonObject).path);
    const set: JsonObject = JSON.parse(readFileSync(join(f.dir, path), 'utf8'));
    const options = (set.asks as JsonObject[])[0]!.options as JsonObject[];
    const delegated = defect.endsWith('decision');
    if (defect === 'ambiguous assembly') set.assembly = { rule: ['single'] };
    if (defect === 'non-string label') {
      const option = options.find(o => o.id === 'keep')!;
      const shown = (choice.picks as JsonObject[])[0]!.shown as JsonObject;
      option.label = shown.label = [option.label!];
    }
    if (delegated) {
      const option = options.find(o => o.id === 'auto')!;
      const ask = 'post_composition';
      choice.picks = [{ ask, option_id: 'auto', shown: { label: option.label!, effect: option.effect! } }];
      answer.delegated = true;
      answer.asks = [{ id: ask, state: 'delegated' }];
      const value = answer.value!;
      delete answer.value;
      const fragment = { ask, fragment: value };
      const covers = defect === 'conflicting decision' ? 'post_timing' : ask;
      const fragments = defect === 'conflicting decision' ? [fragment] : [fragment, fragment];
      if (defect === 'sparse decision') delete fragments[1];
      answer.agent_decision = { by: 'agent', at: testClock.iso(), reasoning: 'Keep this scene.', covers, fragments, value };
    }
    choice.set = f.write(path, JSON.stringify(set));
    const citation: JsonObject = delegated ? { delegated: true } : { quote: String(answer.verbatim) };
    expect(() => resolveAnswerValue(f.dir, 'guide', answer, citation)).toThrow(refusal('SCENE_CHOICE_MISSING'));
  });
}

test('a derived plate receipt cannot disguise a duplicate key', () => {
  const dir = tempDir();
  const painting = { path: 'painting.png', sha256: hash('painting') };
  const mask = { path: 'mask.png', sha256: hash('mask') };
  const spec = 'rig-parts-plate-receipt/1';
  const report = { spec, mode: 'foreground', painting, mask: { source: 'figure-mask', from: '.', ...mask },
    model: null, params: {}, graph: 'rig-parts/plate-foreground/1', gpu: null, output: file };
  const check = (bytes: Buffer) => {
    const receipt = { ...retain(dir, 'receipt.json', bytes), spec };
    const derived = [{ ...file, kind: 'prepared-input', sources: [painting, mask], receipt }];
    validateAgentPlateRegistration(dir, { derived }, [{ ...file, registered: { kind: 'derived', ref: 'derived[0]' } }]);
  };
  expect(() => check(Buffer.from(JSON.stringify(report)))).not.toThrow();
  expect(() => check(corruptPath.escaped(JSON.stringify(report)))).toThrow(refusal('SCENE_PLATE_UNREGISTERED'));
});

test('a previously unobserved file cannot be retained below a linked external parent', () => {
  const dir = tempDir();
  symlinkSync(tempDir(), join(dir, 'alias'));
  expect(isRetainedBoundPath(dir, 'alias/new.json')).toBe(false);
});

test('a shadowing key cannot stand in for snapshot config', () => {
  const dir = tempDir();
  const bytes = Buffer.from(JSON.stringify(snapshot).replace('"config":', '"constructor":'));
  const binding = retain(dir, 'snapshot.json', bytes);
  expect(() => retainedCurrentPartsStructure(dir, binding)).toThrow(refusal('STRUCTURE_DECISIONS_INVALID'));
});

test('a repeated mesh pointer cannot be retained twice', () => {
  const dir = tempDir();
  const item = { path: '/meshes/body', value: {} };
  const bytes = Buffer.from(JSON.stringify({ ...snapshot, entries: [item, item] }));
  const binding = retain(dir, 'snapshot.json', bytes);
  expect(() => retainedCurrentPartsStructure(dir, binding)).toThrow(refusal('STRUCTURE_DECISIONS_INVALID'));
});

test('an absent mesh named __proto__ cannot match an empty declaration', () => {
  const dir = tempDir();
  const config = retain(dir, 'derived/drafts/base/config.json', Buffer.from('{"meshes":{}}'));
  const draft = { id: 'base', config };
  const record = { schema: STRUCTURE_SCHEMA, draft_id: draft.id, config, entries: [{ path: '/meshes/__proto__', value: {} }] };
  const errors: Finding[] = [];
  validateStructureSnapshot(dir, { drafts: [draft] }, draft.id, record, 'structure', errors);
  expect(errors).toContainEqual(refusal('STRUCTURE_DECISIONS_CONFLICT'));
});

for (const defect of ['unsafe version', 'duplicate post', 'null row', 'sparse row']) {
  test(`compose inventory refuses ${defect}`, () => {
    const version = defect === 'unsafe version' ? '9007199254740993' : '1';
    const out = 'outputs/v' + version + '/compose';
    const outputs: Json[] = [{ ...file, path: out + '/model.json' }];
    if (defect === 'null row') outputs.push(null);
    if (defect === 'sparse row') outputs.length++;
    const post = { n: Number(version), kind: 'post', outputs };
    const versions = defect === 'duplicate post' ? [post, post] : [post];
    expect(() => composeInventory({ versions }, { compose: { out } })).toThrow(refusal('DIRECTION_COMPOSE_INVENTORY'));
  });
}

test('compose run must account for each declared plate slot', () => {
  const consumed = readComposeRun(Buffer.from(JSON.stringify(run)), 'run.json');
  expect(() => validateComposeRunInputs(consumed, { plates: [null] }, file.sha256, [], 'run.json'))
    .toThrow(refusal('DIRECTION_COMPOSE_RUN_PLATE'));
});

test('an extra non-object character cannot disappear from the producer report', () => {
  const f = composeFixture();
  (f.report.characters as Json[]).push(null);
  f.put('compose-out/scene.json', f.report);
  expect(() => {
    f.publish();
    readDirection(f.dir, f.load(), 2);
  }).toThrow(refusal('DIRECTION_COMPOSE_PLACEMENT'));
});

test('pending compose bytes require unambiguous JSON even before publication', () => {
  const dir = join(import.meta.dir, 'fixtures/correction-current-direction');
  const project: JsonObject = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const doc: JsonObject = JSON.parse(readFileSync(join(dir, 'specs/direction/scene.json'), 'utf8'));
  expect(() => validateCurrentScene(dir, project, doc)).not.toThrow();
  const binding = doc.compose as JsonObject;
  const text = readFileSync(join(dir, String(binding.path)), 'utf8');
  const bytes = Buffer.from('{"sp\\u0065c":"other",' + text.slice(1));
  binding.sha256 = hash(bytes);
  expect(() => validateCurrentScene(dir, project, doc, undefined, bytes)).toThrow(refusal('SCENE_MALFORMED'));
});

test('a non-string timing date cannot supply a matching citation', () => {
  const f = composeFixture();
  const project = f.load();
  const timing = collectItems(project, { collection: null }).find(row => row.id === 'post_timing')!.raw as JsonObject;
  const read = () => citedAnswerValues(f.dir, project, f.doc, 'post_timing', false);
  expect(read().length).toBeGreaterThan(0);
  timing.at = [timing.at!];
  expect(read).toThrow(refusal('DIRECTION_COMPOSE_CITATION'));
});

test('a post date cannot be coerced from a singleton array', () => {
  const f = composeFixture();
  expect(f.publish().exit).toBe(0);
  const project = f.load();
  const post = (project.versions as JsonObject[]).find(v => v.n === 2)!;
  post.at = [post.at!];
  expect(() => readDirection(f.dir, project, 2)).toThrow(refusal('DIRECTION_COMPOSE_INVENTORY'));
});

test('a scene input receipt cannot borrow metadata from a different path', () => {
  const dir = tempDir();
  writeFileSync(join(dir, file.path), 'plate');
  const inputs = [{ ...file, path: 'other.png', bytes: 5, origin: 'fixture', at }];
  expect(() => validateAgentPlateRegistration(dir, { inputs }, [plate])).toThrow(refusal('SCENE_PLATE_UNREGISTERED'));
});

test('a compose build cannot contain a lone surrogate', () => {
  const bytes = Buffer.from(JSON.stringify(run).replace('"build":"rig"', '"build":"\\ud800"'));
  expect(() => readComposeRun(bytes, 'run.json')).toThrow(refusal('DIRECTION_COMPOSE_RUN'));
});

test('a malformed scene author cannot bypass agent choice checks with whitespace', () => {
  const dir = tempDir();
  const ref = { n: 1, ...retain(dir, scenePath(1), Buffer.from(JSON.stringify(scene))) };
  expect(() => committedScene(dir, { scenes: [{ ...ref, at, by: ' agent ' }] }, ref)).toThrow(refusal('SCENE_MALFORMED'));
});

test('legacy snapshot config cannot hide duplicate declarations behind its digest', () => {
  const dir = tempDir();
  const config = retain(dir, 'derived/drafts/base/config.json', Buffer.from('{"meshes":{"part":1,"part":2}}'));
  const draft = { id: 'base', config };
  const record = { schema: STRUCTURE_SCHEMA, draft_id: draft.id, config, entries: [{ path: '/meshes/part', value: 2 }] };
  const errors: Finding[] = [];
  validateStructureSnapshot(dir, { drafts: [draft] }, draft.id, record, 'structure', errors);
  expect(errors).toContainEqual(refusal('STRUCTURE_DECISIONS_INVALID'));
});
