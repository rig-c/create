import { DERIVED_LAYERS_SOURCE_MISMATCH, layersExportSource } from './prepared-inputs-layers.ts';
import { hashRunFolder } from './prepared-inputs-paths.ts';
import { joinMember, RunMemberUnreadable } from './prepared-inputs-run.ts';
import { refuse } from './refusal.ts';
import type { FileBinding } from './parts-verdict.ts';

export function bindPreparedRun(dir: string, output: string, path: string, inputs: readonly FileBinding[]): ReturnType<typeof hashRunFolder> {
  let producerSource: ReturnType<typeof layersExportSource>;
  let run: ReturnType<typeof hashRunFolder>;
  try {
    run = hashRunFolder(dir, output, bytes => { producerSource = layersExportSource(bytes); });
  } catch (error) {
    const failed = error instanceof RunMemberUnreadable ? error.memberPath : output;
    refuse('DERIVED_FILE_UNREADABLE', `cannot read '${failed}'; no record written`);
  }
  const manifest = joinMember(output, 'layers.json');
  if (producerSource?.kind === 'invalid-psd') {
    refuse(DERIVED_LAYERS_SOURCE_MISMATCH, `${path}.path: '${manifest}' has invalid producer source metadata. Restore it or rerun rig-parts layers --export before binding.`);
  }
  if (producerSource) {
    const [input] = inputs;
    const expectedHash = producerSource.sha256;
    const mismatch = producerSource.kind === 'psd'
      ? inputs.length !== 1 || input?.sha256 !== expectedHash || !/\.psd$/i.test(input.path)
      : inputs.some(input => /\.psd$/i.test(input.path) && input.sha256 !== expectedHash);
    if (mismatch) {
      const supplied = inputs.map(input => `${input.path} (${input.sha256})`).join(', ');
      const remedy = producerSource.kind === 'psd'
        ? 'Restore and bind the single registered PSD used for export, or export again from the intended PSD.'
        : 'Bind the run through its verified painting lineage, or export directly from the intended PSD.';
      refuse(DERIVED_LAYERS_SOURCE_MISMATCH, `${path}.source: '${manifest}' records producer input '${producerSource.path}' (sha256 ${expectedHash}), which does not match the supplied source list ${supplied}. ${remedy}`);
    }
  }
  return run;
}
