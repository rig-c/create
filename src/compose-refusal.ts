import { closed, directionJson } from './direction.ts';
import { sceneBinding } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';

export const COMPOSE_REFUSAL_PATH = 'compose-refusal.json';
import { RETAINED_COMPOSE_REFUSAL_SUFFIX } from './compose-refusal-suffix.ts';
export { RETAINED_COMPOSE_REFUSAL_SUFFIX };
const COMPOSE_REFUSAL_SPEC = 'rig-compose-refusal/1';

export interface ComposeFinding {
  code: string;
  object: string;
  data: Json;
}

export interface ComposeRefusal {
  stage: 'compose' | 'check' | 'motion-seams';
  findings: ComposeFinding[];
}

/** Read only reports from the exact scene passed to Parts. Unbound reports authorize no recovery. */
export function readComposeRefusal(bytes: Buffer, path: string, source: JsonObject): ComposeRefusal | undefined {
  let report: JsonObject;
  try { report = directionJson(bytes, path); }
  catch { return; }
  if (!closed(report, ['spec', 'parts_version', 'scene', 'stage', 'count', 'findings'])
    || report.spec !== COMPOSE_REFUSAL_SPEC || typeof report.parts_version !== 'string' || !report.parts_version.trim()
    || !sceneBinding(report.scene) || report.scene.path !== source.path || report.scene.sha256 !== source.sha256
    || (report.stage !== 'compose' && report.stage !== 'check' && report.stage !== 'motion-seams')
    || !Array.isArray(report.findings) || !report.findings.length || report.count !== report.findings.length) return;
  const findings: ComposeFinding[] = [];
  for (const row of report.findings) {
    if (!closed(row, ['code', 'object', 'detail', 'data']) || typeof row.code !== 'string' || !row.code
      || typeof row.object !== 'string' || typeof row.detail !== 'string' || row.data === undefined) return;
    findings.push({ code: row.code, object: row.object, data: row.data });
  }
  return { stage: report.stage, findings };
}

export function composeStageFindings(report: ComposeRefusal | undefined): readonly ComposeFinding[] {
  return report?.stage === 'compose' ? report.findings : [];
}

export function idleSearchLimitReached(finding: ComposeFinding): boolean {
  if (finding.code !== 'SCENE_WITH_IDLE_DURATION' || !closed(finding.data, ['idle_period', 'clip_period', 'search'])) return false;
  const { idle_period, clip_period, search } = finding.data;
  const period = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) && value > 0;
  return period(idle_period) && period(clip_period) && closed(search, ['limit', 'result'])
    && search.limit === 10_000 && closed(search.result, ['none']) && search.result.none === 'limit';
}
