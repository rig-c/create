export const CURRENT_DIRECTION_PATH = 'specs/direction/direction.json';
export const CURRENT_DIRECTION_SPEC = 'rig-create/direction@4';
export const COMPOSE_RUN_PATH = 'compose-run.json';

export type Binding = { path: string; sha256: string };
export type DirectionFailure = Error & { readonly code: string; readonly path: string };
export type DirectionFailureClass<T extends DirectionFailure = DirectionFailure> =
  new (code: string, path: string, why: string, remedy?: string) => T;

export type DirectionFinding = {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly remedy?: string;
};
