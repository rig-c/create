export interface Finding {
  readonly code: string;
  /** The object refused, as a path into project.json: `interview.waypoints[bones].guide`, `plan.steps[assemble]`, `signoffs[2]`, `stage`. */
  readonly path: string;
  readonly message: string;
  /** When present, use this finding-specific remedy in next instead of the code catalogue. */
  readonly remedy?: string;
}
