import { isOpenOutputCommentFinding } from './comment-closures.ts';
import { formatProvenance } from './provenance.ts';
import { formatFeedback } from './feedback.ts';
import { type CheckReport } from './check-context.ts';

/** The human-readable report: one line per finding, then a summary. */
export function formatReport(report: CheckReport): string {
  const lines = [`interview --check: ${report.project_dir}`];
  if (report.parts !== null && report.derived !== null) {
    lines.push(
      `  @rig-c/parts ${report.parts.version} (${report.parts.read_from}): ${report.derived.waypoints.length} waypoints (${report.derived.waypoints.join(', ')}), ${report.derived.post_items.length} post items`,
    );
  }
  if (report.stage !== null) {
    lines.push(`  stage ${report.stage}${report.effective_stage !== report.stage ? ` (checked as ${report.effective_stage})` : ''}`);
  }
  lines.push(...formatProvenance(report.provenance));
  if (report.current_motion_provenance) {
    const code = 'CURRENT_MOTION_PROVENANCE_VERIFIED';
    lines.push(`  INFO ${code}: current.motion.provenance is verified against ${String(report.current_motion_provenance.registration)} and its bound idle frames`);
  }
  lines.push(...formatFeedback(report.feedback));
  for (const amendment of report.amendments ?? []) {
    lines.push(`  ${amendment.path} ${String(amendment.target.stage)} ${String(amendment.target.kind)} ${String(amendment.target.id)}`);
    lines.push(`    lapsed (${amendment.lapsed.length})`);
    for (const a of amendment.lapsed) lines.push(`      ${a.path} ${a.stage}${a.checkpoint === undefined ? '' : ` checkpoint ${a.checkpoint}`}: ${a.reason} (${a.gap})`);
    lines.push(`    upstream live (${amendment.upstream.length})`);
    for (const a of amendment.upstream) lines.push(`      ${a.path} ${a.stage}: ${a.reason}`);
    lines.push(`    keep-by-binding (${amendment.keep_by_binding.length})`);
  }
  for (const entry of report.ledger ?? []) {
    lines.push(`  drafts[${entry.draft}] fixes [${entry.fixes.join(', ')}]${entry.known_regressions.length ? `; known regressions [${entry.known_regressions.join(', ')}]` : ''}`);
    for (const failure of entry.accepted_failures ?? []) {
      const measured = failure.measured === undefined ? '' : ` (measured ${JSON.stringify(failure.measured)})`;
      lines.push(`    ${failure.id} FAIL${measured} (accepted failure): ${failure.reason}`);
    }
  }
  for (const comment of report.comments ?? []) {
    lines.push(`  comments[${comment.comment}] ${comment.status}${comment.closed ? ' (closed)' : ''}: ${comment.comments.length} comment(s)`);
  }
  for (const r of report.refusals) lines.push(`  REFUSED ${r.code}: ${r.message}`);
  for (const w of report.warnings) lines.push(`  warning ${w.code}: ${w.message}`);
  for (const hole of report.holes ?? []) lines.push(`  HOLE ${hole.code}: ${hole.message}`);
  const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
  const gradedStage = report.effective_stage ?? report.stage;
  const storedStage = gradedStage !== report.stage ? ` (recorded stage ${report.stage})` : '';
  const warningCount = n(report.warnings.length, 'warning');
  if (!report.ok) {
    lines.push(`not clear: ${n(report.refusals.length, 'refusal')}, ${warningCount}${report.holes?.length ? `, ${n(report.holes.length, 'hole')}` : ''}${storedStage ? `; checked as ${gradedStage}${storedStage}` : ''}`);
  } else if (report.warnings.some(warning => isOpenOutputCommentFinding(warning) || warning.code === 'OUTPUT_COMMENT_UNINGESTED')) {
    lines.push(`open output comments: ${warningCount}; recorded stage ${report.stage}${storedStage ? `; checked as ${gradedStage}` : ''}`);
  } else if (report.stage === 'accepted' && report.warnings.some(warning => warning.code === 'OUTPUT_STALE')) {
    lines.push(`stale outputs: ${warningCount}; recorded stage ${report.stage}${storedStage ? `; checked as ${gradedStage}` : ''}`);
  } else {
    lines.push(`clean: ${warningCount}; the record is complete for stage ${gradedStage}${storedStage}`);
  }
  return lines.join('\n');
}
