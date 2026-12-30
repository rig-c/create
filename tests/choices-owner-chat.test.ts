import { obj, arr } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { validateChoice, choiceVerbatim } from '../src/choices.ts';
import { jobHash, jobPrivateRoot, writePrivateJson } from '../src/job-outbox.ts';
import { interviewAnswerCommand as rawInterviewAnswer } from '../src/choice-writers.ts';
import { ownerChatArgs } from './helpers.ts';
import { checkProject, testClock } from './clock.ts';
import { load, current, code, working } from './choices-fixture.ts';

afterEach(() => testClock.reset());

test.each(['rig_type','motion'])('owner chat retains exact words beside checked picks with shared images: %s', question => {
  const w=working(question);const words='  Keep the shown choice.\r\n';const file=join(w.dir,'owner.txt');writeFileSync(file,words);
  const said=new Date(testClock.now()-500).toISOString();
  const args=[question,w.dir,'--set',w.path,'--sha256',w.hash,'--by','user',
    ...arr(w.set.asks).flatMap(a=>['--pick',`${String(obj(a).id)}=keep`]),
    '--owner-chat',file,'--said-at',said,'--relayed-by','operator'];
  const record=JSON.parse(rawInterviewAnswer(args,testClock.now()));
  expect(record.owner_words).toBe(words);expect(record.said_at).toBe(said);expect(record.relayed_by).toBe('operator');
  expect(record.at).toBe(new Date(testClock.now()).toISOString());expect(record.at).not.toBe(said);
  const choice = obj(record.choice);
  expect(record.verbatim).toBe(choiceVerbatim(arr(choice.picks).map(obj), choice.note));
  expect(record.source).toBe('owner chat, relayed');
  expect(record.actId).toBeUndefined();expect(record.act_id).toBeUndefined();
  expect(current(load(w.dir),question).raw).toEqual(record);
});

test.each([
  ['reference', 'reference'],
  ['meshes', 'density'],
] as const)('#1495 relayed Auto preserves exact owner words and reads the legacy projection: %s', (question, autoAsk) => {
  const w = working(question);
  const words = '  이 항목은 맡길게요.\r\n';
  const wordsFile = join(w.dir, 'owner.txt');
  const note = 'Keep this alongside the recorded picks.\n';
  const noteFile = join(w.dir, 'note.txt');
  writeFileSync(wordsFile, words);
  writeFileSync(noteFile, note);
  const picks = arr(w.set.asks).map(ask => {
    const id = String(obj(ask).id);
    return [id, id === autoAsk ? 'auto' : 'keep'] as const;
  });
  const record = obj(JSON.parse(rawInterviewAnswer([
    question, w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'owner',
    ...picks.flatMap(([id, option]) => ['--pick', `${id}=${option}`]),
    ...ownerChatArgs(wordsFile, new Date(testClock.now() - 500).toISOString()), '--note-file', noteFile,
  ], testClock.now())));
  expect(record).toMatchObject({
    delegated: picks.length === 1, verbatim: words, owner_words: words, agent_decision: { covers: autoAsk },
    choice: { note, picks: picks.map(([ask, option_id]) => ({ ask, option_id })) },
  });
  const stored = load(w.dir);
  const item = current(stored, question);
  expect(item.raw).toEqual(record);
  const finding = expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: item.path });
  expect(checkProject(w.dir, stored).refusals).not.toContainEqual(finding);

  const legacy = structuredClone(stored);
  const choice = obj(record.choice);
  obj(current(legacy, question).raw).verbatim = choiceVerbatim(arr(choice.picks).map(obj), choice.note);
  expect(checkProject(w.dir, legacy).refusals).not.toContainEqual(finding);

  const altered = structuredClone(stored);
  obj(current(altered, question).raw).verbatim = words.trim();
  expect(checkProject(w.dir, altered).refusals).toContainEqual(finding);
  const incomplete = { ...record };
  delete incomplete.relayed_by;
  expect(code(() => validateChoice(w.dir, stored, item, incomplete))).toBe('INTERVIEW_CHOICE_INVALID');
});

test('#1514 requires a new pick to follow its draft and keys stored findings on the writer stamp', () => {
  const boundary = Date.parse('2026-12-04T04:00:00Z');
  const w = working('rig_type', boundary - 2_000);
  const words = join(w.dir, 'owner.txt');
  writeFileSync(words, 'Keep the shown rig type.');
  const before = readFileSync(join(w.dir, 'project.json'));
  const args = ['rig_type', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'owner', '--pick', 'rig_type=keep',
    '--owner-chat', words, '--relayed-by', 'operator'];
  const early = new Date(boundary - 2_001).toISOString();
  const diagnostic = 'INTERVIEW_PICK_PREDATES_OPTIONS';
  for (const recordedAt of [boundary - 1, boundary]) {
    expect(code(() => rawInterviewAnswer([...args, '--said-at', early], recordedAt))).toBe(diagnostic);
    expect(readFileSync(join(w.dir, 'project.json'))).toEqual(before);
  }

  rawInterviewAnswer([...args, '--said-at', String(w.set.drafted_at)], boundary - 1);
  const imported = load(w.dir);
  const pick = obj(current(imported, 'rig_type').raw);
  pick.said_at = early;
  expect(pick.relay_chronology_checked).toBe(true);
  delete pick.relay_chronology_checked;
  testClock.set(boundary);
  const finding = expect.objectContaining({ code: diagnostic, path: 'interview.framing[rig_type].answer.said_at' });
  const legacy = checkProject(w.dir, imported);
  expect(legacy.warnings).toContainEqual(finding);
  expect(legacy.refusals).not.toContainEqual(finding);
  pick.at = new Date(boundary).toISOString();
  expect(checkProject(w.dir, imported).warnings).toContainEqual(finding);
  pick.relay_chronology_checked = true;
  const currentReport = checkProject(w.dir, imported);
  expect(currentReport.refusals).toContainEqual(finding);
  expect(currentReport.warnings).not.toContainEqual(finding);
});

test.each([0, 500])('#1422 accepts owner words at or after the option draft (+%i ms)', offset => {
  const w = working('rig_type');
  const words = join(w.dir, 'owner.txt');
  writeFileSync(words, 'Keep the shown rig type.');
  const said = new Date(Date.parse(String(w.set.drafted_at)) + offset).toISOString();
  const answer = rawInterviewAnswer(['rig_type', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'owner', '--pick', 'rig_type=keep',
    '--owner-chat', words, '--said-at', said, '--relayed-by', 'operator'], testClock.now());
  expect(JSON.parse(answer).said_at).toBe(said);
  expect(checkProject(w.dir).warnings.map(finding => finding.code)).not.toContain('INTERVIEW_PICK_PREDATES_OPTIONS');
});

test.each([true, false])('#1422 a cited publication falls back to the draft only when its clock is absent (%s)', timed => {
  const boundary = Date.parse('2026-12-04T04:00:00Z');
  const w = working('rig_type', boundary - 3_000);
  const projectPath = join(w.dir, 'project.json');
  const original = readFileSync(projectPath);
  const words = join(w.dir, 'owner.txt');
  writeFileSync(words, 'Keep the shown rig type.');
  const jobId = 'synthetic-interview-job';
  const publicationId = 'synthetic-publication';
  const shown = { questionId: 'rig_type', setId: String(w.set.id), path: w.path, sha256: w.hash };
  const publishedAt = new Date(boundary - 1_500).toISOString();
  const acknowledgment = join(jobPrivateRoot(w.dir), 'acknowledged-publications', `${jobHash(JSON.stringify([jobId, publicationId]))}.json`);
  writePrivateJson(acknowledgment, { schema: 'rig-create/job-acknowledged@1', jobId, publicationId, generation: 1,
    requestId: 'synthetic-request', result: { kind: 'option-set', questionId: shown.questionId, setId: shown.setId },
    versionHash: jobHash(original),
    ...(timed ? { interview: { sets: [shown], publishedAt } } : {}) });
  const args = ['rig_type', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'owner', '--pick', 'rig_type=keep',
    '--owner-chat', words, '--relayed-by', 'operator',
    '--job', jobId, '--publication', publicationId];
  const early = new Date(boundary - 1_501).toISOString();
  const diagnostic = 'INTERVIEW_PICK_PREDATES_PUBLICATION';
  if (timed) {
    for (const recordedAt of [boundary - 1, boundary]) {
      expect(code(() => rawInterviewAnswer([...args, '--said-at', early], recordedAt))).toBe(diagnostic);
      expect(readFileSync(projectPath)).toEqual(original);
    }
  }
  const answer = JSON.parse(rawInterviewAnswer([...args, '--said-at', timed ? publishedAt : early], boundary - 1));
  expect(answer.choice.publication).toEqual({ job_id: jobId, publication_id: publicationId, question: shown.questionId,
    set_id: shown.setId, option_set: { path: w.path, sha256: w.hash }, ...(timed ? { published_at: publishedAt } : {}) });
  rmSync(jobPrivateRoot(w.dir), { recursive: true });
  testClock.set(boundary);
  const imported = load(w.dir);
  const pick = obj(current(imported, 'rig_type').raw);
  pick.said_at = early;
  expect(pick.relay_chronology_checked).toBe(true);
  delete pick.relay_chronology_checked;
  const legacy = checkProject(w.dir, imported);
  expect(legacy.refusals.map(finding => finding.code)).not.toContain(diagnostic);
  expect(legacy.warnings.some(finding => finding.code === diagnostic)).toBe(timed);
  pick.at = new Date(boundary).toISOString();
  expect(checkProject(w.dir, imported).warnings.some(finding => finding.code === diagnostic)).toBe(timed);
  pick.relay_chronology_checked = true;
  const currentReport = checkProject(w.dir, imported);
  expect(currentReport.refusals.some(finding => finding.code === diagnostic)).toBe(timed);
  expect(currentReport.warnings.map(finding => finding.code)).not.toContain(diagnostic);
});

test.each(['','  \r\n'])('blank owner words refuse atomically: %j', words => {
  const w=working('rig_type');const file=join(w.dir,'owner.txt');writeFileSync(file,words);
  const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>rawInterviewAnswer(['rig_type',w.dir,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','rig_type=keep',
    '--owner-chat',file,'--said-at',new Date(testClock.now()-500).toISOString(),'--relayed-by','operator'],testClock.now()))).toBe('OWNER_CHAT_INVALID');
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});

test.each(['--said-at','--relayed-by','agent','--from-review','bad-pick'])('owner chat refuses missing/mixed authority and invalid picks atomically: %s', change => {
  const w=working('rig_type');const file=join(w.dir,'owner.txt');writeFileSync(file,'Keep this.');
  const args=['rig_type',w.dir,'--set',w.path,'--sha256',w.hash,'--by',change==='agent'?'agent':'user',
    '--pick',change==='bad-pick'?'rig_type=missing':'rig_type=keep','--owner-chat',file,
    '--said-at',new Date(testClock.now()-500).toISOString(),'--relayed-by','operator'];
  if(change.startsWith('--') && change!=='--from-review')args.splice(args.indexOf(change),2);
  if(change==='--from-review')args.push('--from-review','synthetic-act');
  const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>rawInterviewAnswer(args,testClock.now()))).toBe(
    change==='--from-review'?'SIGNOFF_FROM_REVIEW_REMOVED':change==='bad-pick'||change==='agent'?'INTERVIEW_CHOICE_INVALID':'OWNER_CHAT_INVALID',
  );
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});
