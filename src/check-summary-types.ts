import type { ConfigRead } from './provenance-config-read.ts';
import type { JsonObject } from './templates.ts';

export interface AmendmentApproval {
  readonly path: string;
  readonly stage: string;
  readonly checkpoint?: string;
  readonly reason: string;
  readonly gap?: string;
}

export interface AmendmentSummary {
  readonly path: string;
  readonly target: JsonObject;
  readonly lapsed: AmendmentApproval[];
  readonly upstream: AmendmentApproval[];
  readonly keep_by_binding: AmendmentApproval[];
}

export interface ProvenanceSummary {
  readonly version: string;
  readonly kind: 'rig' | 'post';
  readonly config_path: string | null;
  readonly config: ConfigRead;
  /** The sections checked: the config's keys when verified, else the ones provenance lists. */
  readonly sections: string[];
}
