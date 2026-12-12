/**
 * Where each top-level section of a `@rig-c/parts` config goes: a rig waypoint,
 * a post item, or nowhere (not a direction call). This is the table in
 * docs/INTERVIEW.md § Waypoints, as data, and the ONLY place the mapping is
 * written. The section list itself is not here: it is read from the installed
 * parts package (src/parts-sections.ts), so a section parts adds that is not
 * on this table is refused by name (`SECTION_UNPLACED`) — a new section is a
 * new question before it is a new line here.
 *
 * `alternates` is not listed: @rig-c/parts 2.4.0 accepts it only inside
 * `assemble` (`assemble.alternates`), so it is part of the `assemble`
 * waypoint's decision, not a section of its own.
 */
export type Placement =
  | { readonly kind: 'waypoint'; readonly waypoint: string }
  | { readonly kind: 'post'; readonly item: string }
  | { readonly kind: 'none'; readonly why: string };

const wp = (waypoint: string): Placement => ({ kind: 'waypoint', waypoint });
const none = (why: string): Placement => ({ kind: 'none', why });

export const SETUP_PAINTING_MEASUREMENT_GUIDANCE =
  'For a measuring pass, declare rgb_tolerance and named stage-grid regions. Leave setup_painting.required unset or false and omit unauthored max_pixels limits. '
  + 'Run rig-parts check with --source and --requirements, then read SETUP_MATCHES_PAINTING.regions[].pixel_count in check.json. '
  + 'Record the basis for each limit, author every max_pixels, and set setup_painting.required: true for the enforcing check.';

export const SECTION_PLACEMENT: Readonly<Record<string, Placement>> = {
  seethrough: wp('seethrough'),
  assemble: wp('assemble'),
  limbs: wp('assemble'),
  scene: wp('assemble'),
  waist: wp('assemble'),
  bones: wp('bones'),
  meshes: wp('meshes'),
  regions: wp('meshes'),
  constraints: wp('constraints'),
  stops: wp('constraints'),
  cloth: wp('constraints'),
  motion: wp('motion'),
  turn: wp('turn'),
  depth: wp('turn'),
  key: none('a name'),
  generation: none('a record of a run'),
  proposed_rig_scale: none('a value the tool proposes'),
  requirements: none(
    `a path to a checks file. ${SETUP_PAINTING_MEASUREMENT_GUIDANCE} `
    + 'A busy project declares setup_painting.figure_mask from a named matte of the original painting at alpha ≥ 128 (parts coverage convention) minus any foreground plane, recorded with derived add. '
    + 'Translated guide sentences land here, after they are asked',
  ),
  motion_seams: none('an observation'),
  note: none('an annotation; parts accepts it beside any object and reads nothing from it'),
};

/** Pipeline order of the rig waypoints; a waypoint not listed here sorts last, by name. */
export const WAYPOINT_ORDER: readonly string[] = ['seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'turn', 'motion'];

/** The framing questions asked before the waypoints (INTERVIEW.md F1, F2). */
export const FRAMING_IDS: readonly string[] = ['rig_type', 'reference'];

/** Reserved post items on retained numbered and three-answer records. */
export const SECTIONLESS_POST_ITEMS: readonly string[] = ['camera_depth', 'post_timing', 'post_composition'];

export const CURRENT_POST_QUESTION = 'post_composition';

export function isRetiredPostQuestion(id: string): boolean {
  return id !== CURRENT_POST_QUESTION && SECTIONLESS_POST_ITEMS.includes(id);
}

export interface DerivedWaypoint {
  readonly id: string;
  /** The parts sections placed on it, in parts' order. */
  readonly config: readonly string[];
}

export interface DerivedSet {
  readonly waypoints: readonly DerivedWaypoint[];
  readonly post_items: readonly DerivedWaypoint[];
  /** Sections present in parts and absent from the table. */
  readonly unplaced: readonly string[];
  /** Sections the table places on a waypoint or post item that parts no longer has (a retired `none` entry is not reported: nothing was asked there). */
  readonly retired: readonly string[];
}

function byOrder(a: string, b: string): number {
  const ia = WAYPOINT_ORDER.indexOf(a);
  const ib = WAYPOINT_ORDER.indexOf(b);
  if (ia === -1 && ib === -1) return a.localeCompare(b);
  if (ia === -1) return 1;
  if (ib === -1) return -1;
  return ia - ib;
}

/** Places every section parts has; the result is what a project's interview is checked against. */
export function deriveWaypoints(sections: readonly string[], turnInterview = true, legacyPost = !turnInterview): DerivedSet {
  const waypoints = new Map<string, string[]>();
  const items = new Map<string, string[]>();
  const unplaced: string[] = [];
  for (const section of sections) {
    const placement = !turnInterview && (section === 'turn' || section === 'depth')
      ? { kind: 'post' as const, item: 'camera_depth' } : SECTION_PLACEMENT[section];
    if (placement === undefined) {
      unplaced.push(section);
    } else if (placement.kind === 'waypoint') {
      waypoints.set(placement.waypoint, [...(waypoints.get(placement.waypoint) ?? []), section]);
    } else if (placement.kind === 'post') {
      items.set(placement.item, [...(items.get(placement.item) ?? []), section]);
    }
  }
  for (const item of legacyPost ? SECTIONLESS_POST_ITEMS : [CURRENT_POST_QUESTION]) {
    if (!items.has(item)) items.set(item, []);
  }
  const present = new Set(sections);
  return {
    waypoints: [...waypoints.entries()].sort(([a], [b]) => byOrder(a, b)).map(([id, config]) => ({ id, config })),
    post_items: [...items.entries()].map(([id, config]) => ({ id, config })),
    unplaced,
    retired: Object.keys(SECTION_PLACEMENT).filter((s) => !present.has(s) && SECTION_PLACEMENT[s]?.kind !== 'none'),
  };
}

/** A direction ask, from INTERVIEW.md's waypoint descriptions, not a config field. */
export interface WaypointAsk {
  readonly id: string;
  readonly text: string;
  readonly required_for?: 'fullscreen.game_logic' | 'other';
}

/** New depth obligations are dated by the rig build; old fixed-view records retain their mapping. */
export const TURN_QUESTION_SPEC = 'rig-create/turn-question@1';
export const HEAD_TURN_SINCE = '2026-11-14T00:00:00Z';
export const TURN_QUESTION = 'Should this rig keep the painted view, or turn its head with depth?';
export const TURN_OPTIONS = [
  { id: 'fixed', kind: 'value', label: 'Fixed view', effect: 'Keep the painted view.', fragment: { mode: 'fixed' } },
  { id: 'turn', kind: 'value', label: 'Head turn', effect: 'The head turns with depth, like the head-turn demo.', fragment: { mode: 'depth' } },
  { id: 'turn-body', kind: 'value', label: 'Head and body turn', effect: 'The head and body turn with depth.', fragment: { mode: 'depth', body: true } },
  { id: 'other', kind: 'other', label: 'Other', effect: 'Describe the view you want.' },
  { id: 'auto', kind: 'auto', label: 'Let the agent decide', effect: 'The agent records its decision before approval.' },
] as const;

export const WAYPOINT_ASKS: Readonly<Record<string, readonly WaypointAsk[]>> = {
  seethrough: [
    { id: 'layers', text: 'What must the layer split keep together or apart?' },
    { id: 'resolution', text: 'What resolution should the layer passes use?' },
    { id: 'head_crop', text: 'What head crop should be used?' },
    { id: 'seed', text: 'What seed should be used?' },
  ],
  assemble: [
    { id: 'projection', text: 'Core keeps the part mask as the boundary. Visible follows the painting rim and can take backdrop pixels. Which projection should assemble use?' },
    { id: 'ground', text: 'Plain preserves the existing rim projection. Busy limits backdrop pickup around thin parts. Is the ground plain or busy? A busy project declares setup_painting.figure_mask from a named matte of the original painting at alpha ≥ 128 (parts coverage convention) minus any foreground plane, recorded with derived add.' },
    { id: 'cut', text: 'Which parts are cut, and how finely?' },
    { id: 'emphasis', text: 'Which parts need detail or must stay exactly as painted?' },
    { id: 'draw_order', text: 'What is the parts draw order?' },
    { id: 'authored', text: 'What is authored new?' },
    { id: 'occluders', text: 'What is kept under occluders?' },
    { id: 'outfits', text: 'Which outfit sets exist?' },
  ],
  turn: [{ id: 'view', text: TURN_QUESTION }],
  bones: [
    { id: 'chains', text: 'Which parts get chains or stay rigid?' },
    { id: 'placement', text: 'Where do bones sit?' },
    { id: 'length', text: 'How long are the chains?' },
  ],
  meshes: [
    { id: 'bend', text: 'Which parts bend smoothly?' },
    { id: 'rigid', text: 'Which parts stay rigid?' },
    { id: 'density', text: 'What mesh density should be used?' },
  ],
  constraints: [
    { id: 'effects', text: 'Which parts move on physics, wind or other effects?' },
    { id: 'strength', text: 'How strongly do those effects act?' },
    { id: 'extent', text: 'How far may the affected parts move?' },
    { id: 'gravity', text: 'What gravity applies?' },
    { id: 'stops', text: 'Where must chains stop?' },
  ],
  motion: [
    { id: 'tracks', text: 'Which moves? Name each one.', required_for: 'other' },
    { id: 'states', text: 'Which game states drive the motion?', required_for: 'fullscreen.game_logic' },
    { id: 'transitions', text: 'What moves it from one state to the next?', required_for: 'fullscreen.game_logic' },
    { id: 'extent', text: 'How far does each motion move?' },
    { id: 'speed', text: 'How fast does each motion move?' },
    { id: 'loop', text: 'How long is the motion loop?' },
    { id: 'blink', text: 'Should it blink?', required_for: 'other' },
  ],
};
