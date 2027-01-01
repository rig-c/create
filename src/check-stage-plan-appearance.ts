/** Heuristic only: these phrases name appearance calls, not measured step readings. */
export const APPEARANCE_IN_MOTION_PHRASES = [
  'perceived jiggle',
  'perceived motion',
  'looks right in the loop',
  'looks right in loop',
  'looks natural in motion',
  'natural motion',
  'smooth motion',
  'visible at 1x',
  'seen at 1x',
] as const;

/** Numeric prose only: commands/URLs and viewing scales such as 1x are not readings. */
function hasNumericReading(bar: string): boolean {
  const prose = bar.replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const number = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)`;
  const unit = String.raw`(?:px|pixels?|mm|cm|m|deg|degrees?|rad|radians?|ms|s|seconds?|frames?|world units?|units?)\b|[%°]`;
  return new RegExp(String.raw`(?<![\w.])${number}\s*(?:${unit})`, 'i').test(prose)
    || new RegExp(String.raw`(?:<=|>=|<|>|=|≤|≥)\s*${number}(?![\w.])|(?<![\w.])${number}\s*(?:<=|>=|<|>|=|≤|≥)`).test(prose);
}

export function appearanceBarFinding(id: string, phase: 'rig' | 'post', bar: string) {
  const text = bar.toLowerCase().replace(/\s+/g, ' ');
  const phrase = APPEARANCE_IN_MOTION_PHRASES.find((p) => new RegExp(String.raw`\b${p}\b`).test(text));
  if (phrase === undefined || hasNumericReading(bar)) return;
  const path = `plan.steps[${id}].bar`;
  const review = phase === 'rig' ? 'rig-review' : 'direction-review';
  return {
    code: 'STEP_APPEARANCE_REVIEW', path,
    message: `${path}: "${phrase}" has no numeric reading; move the appearance call to a person's ${review}, with the step's measured readings as context (docs/INTERVIEW.md § Appearance belongs to a person's review)`,
  };
}
