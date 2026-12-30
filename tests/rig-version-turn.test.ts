import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TURN_OPTIONS, TURN_QUESTION } from '../src/waypoints.ts';
import { DEPTH_MAP_BINDING_SINCE, rigRegistrationFindings, turnExtraGroup, turnExtraGroupMoves, turnMissingBodyGroup } from '../src/rig-version.ts';
import { checkProject, testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, approveFrozenParts, depthSetup, boundDepthSetup } from './helpers/rig-version.ts';

registerCleanup();

describe('#514 producer depth bindings in frozen registration reader', () => {
  describe('#563 a head-turn answer and a registered body group', () => {
    function bodySetup(body: JsonObject | undefined, mode = 'depth') {
      const base = depthSetup();
      const config = JSON.parse(readFileSync(join(base.dir, 'source/config.json'), 'utf8'));
      if (body !== undefined) config.turn.body = body;
      put(base.dir, 'source/config.json', config);
      const recipe = JSON.parse(readFileSync(join(base.dir, 'source/manifest.json'), 'utf8')).recipeSha256;
      expect(seedRig(base.args).exit).toBe(0);
      const project = base.load();
      arr(obj(project.interview).waypoints).push({ id: 'turn', guide: { delegated: false, value: { mode }, by: 'user', at: '2026-11-08T00:00:00Z', verbatim: 'Head turn.' } });
      const steps = arr(obj(project.plan).steps);
      steps.push({ ...structuredClone(obj(steps[0])), id: 'turn', rests_on: ['turn'], status: 'in-progress', status_history: [] });
      return { ...base, project, recipe };
    }
    const codes = (dir: string, project: JsonObject): string[] => {
      const warnings: import('../src/check.ts').Finding[] = [];
      rigRegistrationFindings(dir, project, warnings);
      return warnings.filter(w => w.code === 'RIG_TURN_EXTRA_GROUP').map(w => w.message);
    };

    test('names the default body dial with RIG_TURN_EXTRA_GROUP and keeps the recipe sha256', () => {
      const { dir, project, recipe } = bodySetup({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } });
      expect(turnExtraGroup(dir, project)).toEqual({ version: 1, dial: 'body_yaw_dial', recorded: false });
      const messages = codes(dir, project);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('head-only answer');
      expect(messages[0]).toContain('body_yaw_dial');
      const depth = obj(obj(obj(arr(project.versions)[0]).registration).depth);
      for (const field of ['manifest', 'report'] as const) {
        expect(JSON.parse(readFileSync(join(dir, String(obj(depth[field]).path)), 'utf8')).recipeSha256).toBe(recipe);
      }
    });

    test('names a declared body slider, and a turn step note naming it clears the WARN', () => {
      const { dir, project } = bodySetup({ bone: 'rectangle', pivot: 15, slider: 'torso_dial', roles: { rectangle: 'surface' } });
      expect(codes(dir, project)[0]).toContain('torso_dial');
      const step = obj(arr(obj(project.plan).steps).map(obj).find(s => s.id === 'turn'));
      step.status_history = [{ from_status: 'pending', status: 'in-progress', by: 'agent', at: '2026-11-08T00:00:00Z', note: 'body_yaw_dial is unused.' }];
      expect(codes(dir, project)).toHaveLength(1);
      step.status_history = [{ from_status: 'pending', status: 'in-progress', by: 'agent', at: '2026-11-08T00:00:00Z', note: 'torso_dial is unused: the answer asked for a head turn.' }];
      expect(codes(dir, project)).toEqual([]);
      expect(turnExtraGroup(dir, project)?.recorded).toBe(true);
    });

    test('next names the unused dial as a RIG_TURN_EXTRA_GROUP turn step move until the step is done', () => {
      const { dir, project } = bodySetup({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } });
      const [move] = turnExtraGroupMoves(dir, project);
      expect(move?.field).toBe('plan.steps[turn].status_history[].note');
      expect(move?.act).toContain('RIG_TURN_EXTRA_GROUP');
      expect(move?.act).toContain('body_yaw_dial');
      expect(move?.act).toContain('--groups head');
      expect(move?.act).toContain('turn.body');
      expect(move?.act).toContain('DEPTH_GROUP_LEFT_OUT');
      expect(move?.act).toContain('If you are keeping that registered rig, use the note route below.');
      expect(move?.act).toContain('this is not a complete current-rig recording route');
      expect(move?.act).toContain('pending (or no stored status) goes to in-progress');
      expect(move?.act).toContain('in-progress or a legacy at-checkpoint goes to done');
      expect(move?.act).toContain('rig-create step-status --help');
      const [currentMove] = turnExtraGroupMoves(dir, project, null, true);
      expect(currentMove?.act).toContain('--source-sha256 <digest> --groups head');
      expect(currentMove?.act).toContain('rig-create record parts --from outputs/parts.next --replacement-record <receipt>');
      expect(currentMove?.act).toContain('rig-parts rig --parts outputs/parts/rig');
      expect(currentMove?.act).toContain('rig-create record rig --from outputs/rig.next --config <bundle>/config.json');
      expect(currentMove?.act).not.toContain('this is not a complete current-rig recording route');
      obj(arr(obj(project.plan).steps).map(obj).find(s => s.id === 'turn')).status = 'done';
      expect(turnExtraGroupMoves(dir, project)).toEqual([]);
      expect(codes(dir, project)).toHaveLength(1);
    });

    test('#792 selection.leftOut in the sha256-bound depth-report.json clears RIG_TURN_EXTRA_GROUP', () => {
      const { dir, project, recipe } = bodySetup({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface', torso: 'surface' } });
      const registration = obj(obj(arr(project.versions)[0]).registration);
      const reportBinding = obj(obj(registration.depth).report);
      const resealReport = (selection: JsonObject | undefined): void => {
        const report = JSON.parse(readFileSync(join(dir, String(reportBinding.path)), 'utf8')) as JsonObject;
        if (selection === undefined) delete report.selection;
        else report.selection = selection;
        const bytes = Buffer.from(`${JSON.stringify(report)}\n`);
        writeFileSync(join(dir, String(reportBinding.path)), bytes);
        reportBinding.sha256 = jobHash(bytes);
        for (const file of arr(registration.files).map(obj)) if (file.path === reportBinding.path) file.sha256 = reportBinding.sha256;
      };
      expect(codes(dir, project)).toHaveLength(1);
      resealReport({ groups: ['head'], leftOut: ['rectangle'] });
      expect(codes(dir, project)).toHaveLength(1);
      expect(turnExtraGroup(dir, project)?.recorded).toBe(false);
      resealReport({ groups: ['head'], leftOut: ['rectangle', 'torso'] });
      expect(codes(dir, project)).toEqual([]);
      expect(turnExtraGroup(dir, project)).toEqual({ version: 1, dial: 'body_yaw_dial', recorded: true });
      expect(turnExtraGroupMoves(dir, project)).toEqual([]);
      expect(JSON.parse(readFileSync(join(dir, String(reportBinding.path)), 'utf8')).recipeSha256).toBe(recipe);
      writeFileSync(join(dir, String(reportBinding.path)), `${JSON.stringify({ spec: 'rig-parts-depth-report/1', selection: { groups: ['head'], leftOut: ['rectangle', 'torso'] }, parts: [] })}\n`);
      expect(codes(dir, project)).toHaveLength(1);
      expect(turnExtraGroup(dir, project)?.recorded).toBe(false);
    });

    test('#792 registration check accepts a head-only depth-report selection and refuses a left-out part that keeps a sheet', () => {
      const { dir, args, load } = boundDepthSetup();
      const manifest = JSON.parse(readFileSync(join(dir, 'source/manifest.json'), 'utf8'));
      manifest.parts.push({ ...manifest.parts[0], part: 'torso' });
      put(dir, 'source/manifest.json', manifest);
      const report = JSON.parse(readFileSync(join(dir, 'source/parts/depth-report.json'), 'utf8'));
      report.manifestSha256 = jobHash(readFileSync(join(dir, 'source/manifest.json')));
      report.selection = { groups: ['head'], leftOut: ['torso'] };
      put(dir, 'source/parts/depth-report.json', report);
      const parts = JSON.parse(readFileSync(join(dir, 'source/parts/parts.json'), 'utf8'));
      parts.parts.push({ ...structuredClone(parts.parts[0]), name: 'torso', from: 'full:author:torso' });
      delete parts.parts[1].depth;
      put(dir, 'source/parts/parts.json', parts);
      writeFileSync(join(dir, 'source/parts/parts/torso.png'), readFileSync(join(dir, 'source/parts/parts/rectangle.png')));
      approveFrozenParts(dir, load(), args);
      testClock.set(new Date(DEPTH_MAP_BINDING_SINCE));
      expect(seedRig(args).exit).toBe(0);
      expect(rigRegistrationFindings(dir, load())).toEqual([]);
      const cleanPartsBytes = readFileSync(join(dir, 'outputs/v1/out/parts.json'));
      const registeredParts = JSON.parse(cleanPartsBytes.toString('utf8'));
      registeredParts.parts[1].depth = registeredParts.parts[0].depth;
      const bytes = Buffer.from(`${JSON.stringify(registeredParts)}\n`);
      writeFileSync(join(dir, 'outputs/v1/out/parts.json'), bytes);
      const p = load(), v = obj(arr(p.versions)[0]);
      for (const f of arr(v.outputs).map(obj)) if (f.path === 'outputs/v1/out/parts.json') { f.sha256 = jobHash(bytes); f.bytes = bytes.length; }
      obj(obj(v.registration).copied).bytes = arr(v.outputs).map(obj).reduce((sum, f) => sum + Number(f.bytes), 0);
      expect(rigRegistrationFindings(dir, p).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
      expect(checkProject(dir, p).refusals.map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');

      writeFileSync(join(dir, 'outputs/v1/out/parts.json'), cleanPartsBytes);
      expect(rigRegistrationFindings(dir, load())).toEqual([]);
      const cleanSheetsBytes = readFileSync(join(dir, 'outputs/v1/out/rig/depth_sheets.json'));
      const sheetsDoc = JSON.parse(cleanSheetsBytes.toString('utf8'));
      const torsoSheet = structuredClone(sheetsDoc.parts[0]);
      torsoSheet.part = 'torso';
      torsoSheet.depth.sources[0].from = 'full:author:torso';
      sheetsDoc.parts.push(torsoSheet);
      const tamperedSheets = Buffer.from(`${JSON.stringify(sheetsDoc)}\n`);
      writeFileSync(join(dir, 'outputs/v1/out/rig/depth_sheets.json'), tamperedSheets);
      const pSheets = load(), vSheets = obj(arr(pSheets.versions)[0]);
      for (const f of arr(vSheets.outputs).map(obj)) {
        if (f.path === 'outputs/v1/out/rig/depth_sheets.json') { f.sha256 = jobHash(tamperedSheets); f.bytes = tamperedSheets.length; }
      }
      obj(obj(obj(vSheets.registration).depth).sheets).sha256 = jobHash(tamperedSheets);
      obj(obj(vSheets.registration).copied).bytes = arr(vSheets.outputs).map(obj).reduce((sum, f) => sum + Number(f.bytes), 0);
      expect(rigRegistrationFindings(dir, pSheets).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
      writeFileSync(join(dir, 'outputs/v1/out/rig/depth_sheets.json'), cleanSheetsBytes);
    });

    test.each([['head only', undefined, 'depth'], ['fixed view', { bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } }, 'fixed'], ['empty body roles', { bone: 'rectangle', pivot: 15, roles: {} }, 'depth']] as const)('%s raises no RIG_TURN_EXTRA_GROUP', (_name, body, mode) => {
      const { dir, project } = bodySetup(body === undefined ? undefined : structuredClone(body) as JsonObject, mode);
      expect(turnExtraGroup(dir, project)).toBeNull();
      expect(codes(dir, project)).toEqual([]);
    });

    test('#1000 body: true suppresses RIG_TURN_EXTRA_GROUP when body roles are declared and raises RIG_TURN_BODY_MISSING when absent', () => {
      const withBody = bodySetup({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } });
      obj(arr(obj(withBody.project.interview).waypoints).map(obj).find(w => w.id === 'turn')!.guide).value = { mode: 'depth', body: true };
      expect(turnExtraGroup(withBody.dir, withBody.project)).toBeNull();
      expect(turnExtraGroupMoves(withBody.dir, withBody.project)).toEqual([]);
      expect(turnMissingBodyGroup(withBody.dir, withBody.project)).toBeNull();
      const warningsWithBody: import('../src/check.ts').Finding[] = [];
      rigRegistrationFindings(withBody.dir, withBody.project, warningsWithBody);
      expect(warningsWithBody.filter(w => w.code === 'RIG_TURN_EXTRA_GROUP' || w.code === 'RIG_TURN_BODY_MISSING')).toEqual([]);

      for (const absent of [undefined, { bone: 'rectangle', pivot: 15, roles: {} }] as const) {
        const withoutBody = bodySetup(absent === undefined ? undefined : structuredClone(absent) as JsonObject);
        obj(arr(obj(withoutBody.project.interview).waypoints).map(obj).find(w => w.id === 'turn')!.guide).value = { mode: 'depth', body: true };
        expect(turnExtraGroup(withoutBody.dir, withoutBody.project)).toBeNull();
        expect(turnMissingBodyGroup(withoutBody.dir, withoutBody.project)).toEqual({ version: 1 });
        const warningsWithoutBody: import('../src/check.ts').Finding[] = [];
        rigRegistrationFindings(withoutBody.dir, withoutBody.project, warningsWithoutBody);
        expect(warningsWithoutBody.filter(w => w.code === 'RIG_TURN_EXTRA_GROUP')).toEqual([]);
        const missing = warningsWithoutBody.filter(w => w.code === 'RIG_TURN_BODY_MISSING');
        expect(missing).toHaveLength(1);
        expect(missing[0]!.path).toBe('versions[v1].registration.config_source');
        expect(missing[0]!.message).toContain('turn.body');
      }
    });

    test('#1000 interview-decision turn records { mode: "depth", body: true } as a delegated answer with the same WARN behaviour and refuses invalid body', async () => {
      const { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } = await import('../src/choice-writers.ts');
      const { OPTIONS_SPEC, optionContext } = await import('../src/choices.ts');
      const runDelegatedScenario = (declaredBodyRoles: JsonObject | undefined): import('../src/check.ts').Finding[] => {
        const base = boundDepthSetup();
        const config = JSON.parse(readFileSync(join(base.dir, 'source/config.json'), 'utf8'));
        if (declaredBodyRoles !== undefined) config.turn.body = declaredBodyRoles;
        put(base.dir, 'source/config.json', config);
        const report = JSON.parse(readFileSync(join(base.dir, 'source/parts/depth-report.json'), 'utf8'));
        report.rigConfigSha256 = jobHash(readFileSync(join(base.dir, 'source/config.json')));
        put(base.dir, 'source/parts/depth-report.json', report);
        approveFrozenParts(base.dir, base.load(), base.args);

        const initial = base.load();
        const interview = obj(initial.interview);
        interview.order = { spec: 'rig-create/stage-order@2', choices_adopted_at: '2026-11-18T12:00:00Z' };
        interview.turn_question = 'rig-create/turn-question@1';
        arr(interview.waypoints).push({ id: 'turn', config: ['turn', 'depth'], prompts: [{ id: 'view', text: TURN_QUESTION }], guide: null, history: [] });
        initial.stage = 'rigging-interview';
        writeFileSync(join(base.dir, 'project.json'), `${JSON.stringify(initial, null, 2)}\n`);

        const draftedAt = '2026-11-19T00:01:00Z';
        const set: JsonObject = {
          schema: OPTIONS_SPEC,
          id: 'turn-delegated-only',
          question: 'turn',
          stage: 'rigging-interview',
          drafted_by: 'agent',
          drafted_at: draftedAt,
          context: optionContext(base.load(), 'rigging-interview', Date.parse(draftedAt), base.dir),
          asks: [{
            id: 'view',
            prompt: TURN_QUESTION,
            options: [
              { id: 'fixed', kind: 'value', label: 'Fixed view', effect: 'Keep the painted view.', fragment: { mode: 'fixed' }, recommended: true, reason: 'Synthetic baseline.' },
              { id: 'turn', kind: 'value', label: 'Head turn', effect: 'The head turns with depth.', fragment: { mode: 'depth' }, recommended: false },
              { id: 'other', kind: 'other', label: 'Other', effect: 'Describe the view.', recommended: false },
              { id: 'auto', kind: 'auto', label: 'Let the agent decide', effect: 'The agent records its decision before approval.', recommended: false },
            ],
          }],
          assembly: { rule: 'merge' },
        };
        const setPath = 'evidence/interview/turn-delegated-only.json';
        put(base.dir, setPath, set);
        const reg = JSON.parse(interviewOptionsCommand(['turn', base.dir, '--file', setPath], Date.parse('2026-11-19T00:02:00Z'))) as JsonObject;
        interviewAnswerCommand(['turn', base.dir, '--set', setPath, '--sha256', String(reg.sha256), '--by', 'synthetic-owner', '--pick', 'view=auto'], Date.parse('2026-11-19T00:03:00Z'));

        const badFragment = join(base.dir, 'bad-turn-fragment.json');
        const reasoning = join(base.dir, 'turn-reasoning.txt');
        writeFileSync(badFragment, JSON.stringify({ mode: 'fixed', body: true }));
        writeFileSync(reasoning, 'Whole-figure turn chosen from accepted structure.');
        const beforeBytes = readFileSync(join(base.dir, 'project.json'));
        expect(() => interviewDecisionCommand(['turn', base.dir, '--by', 'agent', '--reasoning-file', reasoning, '--fragment', `view=${badFragment}`], Date.parse('2026-11-19T00:04:00Z')))
          .toThrow(expect.objectContaining({ code: 'TURN_BODY_VALUE_INVALID' }));
        expect(readFileSync(join(base.dir, 'project.json')).equals(beforeBytes)).toBe(true);

        const goodFragment = join(base.dir, 'good-turn-fragment.json');
        writeFileSync(goodFragment, JSON.stringify({ mode: 'depth', body: true }));
        const recorded = JSON.parse(interviewDecisionCommand(['turn', base.dir, '--by', 'agent', '--reasoning-file', reasoning, '--fragment', `view=${goodFragment}`], Date.parse('2026-11-19T00:04:00Z'))) as JsonObject;
        expect(recorded.value).toEqual({ mode: 'depth', body: true });

        const decided = base.load();
        decided.stage = 'rigging';
        const steps = arr(obj(decided.plan).steps);
        steps.push({ ...structuredClone(obj(steps[0])), id: 'turn', order: 0.5, rests_on: ['turn'], status: 'in-progress', status_history: [] });
        put(base.dir, 'source/depth-citations.json', { turn: [{ entry: 'delegated whole-figure turn', guide: 'turn', delegated: true, asks: ['view'] }] });
        put(base.dir, 'source/at-source.json', { finished_at: '2026-11-19T00:05:00Z' });
        writeFileSync(join(base.dir, 'project.json'), `${JSON.stringify(decided, null, 2)}\n`);
        testClock.set(new Date('2026-11-19T00:06:00Z'));
        expect(seedRig(base.args).exit).toBe(0);

        const warnings: import('../src/check.ts').Finding[] = [];
        expect(rigRegistrationFindings(base.dir, base.load(), warnings)).toEqual([]);
        return warnings;
      };

      const runOptionPickScenario = (declaredBodyRoles: JsonObject | undefined): import('../src/check.ts').Finding[] => {
        const base = boundDepthSetup();
        const config = JSON.parse(readFileSync(join(base.dir, 'source/config.json'), 'utf8'));
        if (declaredBodyRoles !== undefined) config.turn.body = declaredBodyRoles;
        put(base.dir, 'source/config.json', config);
        const report = JSON.parse(readFileSync(join(base.dir, 'source/parts/depth-report.json'), 'utf8'));
        report.rigConfigSha256 = jobHash(readFileSync(join(base.dir, 'source/config.json')));
        put(base.dir, 'source/parts/depth-report.json', report);
        approveFrozenParts(base.dir, base.load(), base.args);
        const initial = base.load();
        const interview = obj(initial.interview);
        interview.order = { spec: 'rig-create/stage-order@2', choices_adopted_at: '2026-11-18T12:00:00Z' };
        interview.turn_question = 'rig-create/turn-question@1';
        arr(interview.waypoints).push({ id: 'turn', config: ['turn', 'depth'], prompts: [{ id: 'view', text: TURN_QUESTION }], guide: null, history: [] });
        initial.stage = 'rigging-interview';
        writeFileSync(join(base.dir, 'project.json'), `${JSON.stringify(initial, null, 2)}\n`);
        const draftedAt = '2026-11-19T00:01:00Z';
        const set: JsonObject = {
          schema: OPTIONS_SPEC,
          id: 'turn-standard-options',
          question: 'turn',
          stage: 'rigging-interview',
          drafted_by: 'agent',
          drafted_at: draftedAt,
          context: optionContext(base.load(), 'rigging-interview', Date.parse(draftedAt), base.dir),
          asks: [{
            id: 'view',
            prompt: TURN_QUESTION,
            options: TURN_OPTIONS.map(option => ({ ...structuredClone(option), recommended: option.id === 'fixed', ...(option.id === 'fixed' ? { reason: 'Synthetic baseline.' } : {}) })) as unknown as JsonObject[],
          }],
          assembly: { rule: 'merge' },
        };
        const setPath = 'evidence/interview/turn-standard-options.json';
        put(base.dir, setPath, set);
        const reg = JSON.parse(interviewOptionsCommand(['turn', base.dir, '--file', setPath], Date.parse('2026-11-19T00:02:00Z'))) as JsonObject;
        const picked = JSON.parse(interviewAnswerCommand(['turn', base.dir, '--set', setPath, '--sha256', String(reg.sha256), '--by', 'synthetic-owner', '--pick', 'view=turn-body'], Date.parse('2026-11-19T00:03:00Z'))) as JsonObject;
        expect(picked.value).toEqual({ mode: 'depth', body: true });
        const decided = base.load();
        decided.stage = 'rigging';
        const steps = arr(obj(decided.plan).steps);
        steps.push({ ...structuredClone(obj(steps[0])), id: 'turn', order: 0.5, rests_on: ['turn'], status: 'in-progress', status_history: [] });
        put(base.dir, 'source/depth-citations.json', { turn: [{ entry: 'picked whole-figure turn', guide: 'turn', quote: 'Head and body turn', asks: ['view'] }] });
        put(base.dir, 'source/at-source.json', { finished_at: '2026-11-19T00:05:00Z' });
        writeFileSync(join(base.dir, 'project.json'), `${JSON.stringify(decided, null, 2)}\n`);
        testClock.set(new Date('2026-11-19T00:06:00Z'));
        expect(seedRig(base.args).exit).toBe(0);
        const warnings: import('../src/check.ts').Finding[] = [];
        expect(rigRegistrationFindings(base.dir, base.load(), warnings)).toEqual([]);
        return warnings;
      };

      const warningsWithoutBody = runDelegatedScenario(undefined);
      const optionWarningsWithoutBody = runOptionPickScenario(undefined);
      expect(warningsWithoutBody.filter(w => w.code === 'RIG_TURN_EXTRA_GROUP')).toEqual([]);
      expect(warningsWithoutBody.filter(w => w.code === 'RIG_TURN_BODY_MISSING')).toHaveLength(1);
      expect(warningsWithoutBody).toEqual(optionWarningsWithoutBody);

      const warningsWithBody = runDelegatedScenario({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } });
      const optionWarningsWithBody = runOptionPickScenario({ bone: 'rectangle', pivot: 15, roles: { rectangle: 'surface' } });
      expect(warningsWithBody.filter(w => w.code === 'RIG_TURN_EXTRA_GROUP' || w.code === 'RIG_TURN_BODY_MISSING')).toEqual([]);
      expect(warningsWithBody).toEqual(optionWarningsWithBody);
    });
  });
});
