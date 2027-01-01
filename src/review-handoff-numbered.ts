import { refuse } from './refusal.ts';
import { asArray, isObject, latestAccepted, latestRig, type Acceptance, type Still, type Versions } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

export interface NumberedHandoff {
  readonly ok: true;
  readonly project_dir: string;
  readonly rig_version: number;
  readonly pre_interview: boolean;
  readonly accepted: Acceptance;
  readonly still?: Still;
  readonly outputs_lost?: readonly { readonly version: number; readonly note: string; readonly source: string }[];
}

/** Select the retained rig before exposing it to post-production. */
export function numberedHandoff(dir: string, record: JsonObject, rig: number | null, versions: Versions,
  explainLapsedAcceptance: (versions: Versions) => string | null, assertFigureMaskApproval: (version: number) => void,
): NumberedHandoff {
  const accepted = latestAccepted(versions);
  const latest = latestRig(versions);
  if (accepted === null || accepted.accepted === null) {
    const lapsed = explainLapsedAcceptance(versions);
    refuse('RIG_VERSION_UNACCEPTED', lapsed !== null ? `rig-review is signed on a lapsed acceptance: ${lapsed} before post work runs`
      : `rig-review is signed, but no rig version has an accepted rig-review verdict naming it`);
  }
  if (latest !== null && latest.n !== accepted.n) {
    refuse(
      'RIG_VERSION_UNACCEPTED',
      `${latest.path}: rig v${latest.n} was built after rig v${accepted.n} was accepted and has no rig-review acceptance of its own; review it before post work runs`,
    );
  }
  if (accepted.configLost !== undefined) {
    refuse('PRE_INTERVIEW_CONFIG_LOST', `${accepted.path}.config_lost: ${accepted.configLost.note}; source: ${accepted.configLost.source}; build and accept a new rig with its retained config before post work`);
  }
  if (accepted.outputsLost !== undefined) {
    refuse('PRE_INTERVIEW_OUTPUTS_LOST', `${accepted.path}.outputs_lost: ${accepted.outputsLost.note}; source: ${accepted.outputsLost.source}; build and accept a new rig with surviving frozen outputs before post work`);
  }
  const still = accepted.stills[0];

  if (rig !== null && rig !== accepted.n) {
    const named = versions.rigs.find((r) => r.n === rig);
    if (named !== undefined && named.accepted !== null) {
      refuse('POST_ON_SUPERSEDED_RIG', `versions[v${rig}]: rig v${rig} was accepted, but rig v${accepted.n} was accepted since; post work runs on v${accepted.n}`);
    }
    refuse('POST_ON_UNACCEPTED_RIG', `versions[v${rig}]: ${named === undefined ? 'no rig version has that number' : `rig v${rig} has no accepted rig-review verdict`}; post work runs on rig v${accepted.n}`);
  }
  assertFigureMaskApproval(accepted.n);
  const losses = asArray(record.versions).flatMap((v) => isObject(v) && v.pre_interview === true && isObject(v.outputs_lost)
    ? [{ version: v.n as number, note: v.outputs_lost.note as string, source: v.outputs_lost.source as string }] : []);
  return { ...(losses.length > 0 ? { outputs_lost: losses } : {}), ok: true, project_dir: dir, rig_version: accepted.n, pre_interview: accepted.preInterview, accepted: accepted.accepted, ...(still ? { still } : {}) };
}
