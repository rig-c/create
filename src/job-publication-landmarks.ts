import { type JobPublishedContext } from '@rig-c/review/job-host';
import { asArray, isObject } from './check-context.ts';
import { jobHash } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { reviewPackageIdentity } from './job-publication-identity.ts';
import { publicationFile } from './job-publication-files.ts';

/** Review's published chest row type where the installed Review declares it; registry releases before act@9 drop the field. */
export type PublishedChestLandmarks = JobPublishedContext extends { readonly chestLandmarks?: infer Rows } ? Rows : never;

export function numberedRigChestLandmarks(root: string, rig: number, packageFiles: Json[]): { chestLandmarks?: PublishedChestLandmarks } {
  const row = (name: string) => packageFiles.find(raw => isObject(raw) && raw.path === name) as JsonObject | undefined;
  const config = row('config.json');
  if (!config) return {};
  return rigChestLandmarks(publicationFile(root, reviewPackageIdentity(rig, config).path), String(config.sha256), () => {
    const model = row('out/check/build/skeleton.model.json');
    return model ? publicationFile(root, reviewPackageIdentity(rig, model).path) : undefined;
  }, `versions[v${rig}].review_package`, 'rebuild the rig version from that config before publishing');
}

/**
 * The rig build's own `meshes.<part>.contour.bust` specs (rig-c/review act@9), one row per chest part, sorted by
 * `skin/slot/attachment`. The spec is copied from the config the build read, never derived; the row binds that config's
 * hash, the part's setup attachment in the retained model (the default skin, the slot's `setup` attachment, the hash of
 * its stored entry) and the model stage. A config without a bust spec carries no field.
 */
export function rigChestLandmarks(configBytes: Buffer, configHash: string, readModel: () => Buffer | undefined,
  at: string, remedy: string): { chestLandmarks?: PublishedChestLandmarks } {
  const config = JSON.parse(configBytes.toString('utf8')) as Json;
  const meshes = isObject(config) && isObject(config.meshes) ? config.meshes : {};
  const chests = Object.entries(meshes).filter(([, entry]) => isObject(entry) && isObject(entry.contour) && Object.hasOwn(entry.contour, 'bust'));
  if (!chests.length) return {};
  const modelBytes = readModel();
  const model = modelBytes ? JSON.parse(modelBytes.toString('utf8')) as Json : undefined;
  const stage = isObject(model) && isObject(model.stage) ? model.stage : undefined;
  const skin = isObject(model) ? asArray(model.skins).filter(isObject).find(value => value.name === 'default') : undefined;
  const rows = chests.map(([slot, entry]) => {
    const setup = isObject(model) ? asArray(model.slots).filter(isObject).find(value => value.name === slot)?.setup : undefined;
    const attachments = isObject(skin?.attachments) ? skin.attachments[slot] : undefined;
    const attachment = typeof setup === 'string' && isObject(attachments) ? attachments[setup] : undefined;
    if (!stage || !isObject(attachment) || attachment.kind !== 'mesh') {
      refuse('JOB_PUBLICATION_INVALID', `${at}: config meshes.${slot}.contour.bust needs a setup mesh attachment for slot ${slot} in the retained model; ${remedy}`);
    }
    return {
      slot, skin: 'default', attachment: setup as string, basis: 'setup',
      source: { hash: jobHash(JSON.stringify(attachment)), frame: { width: stage.width, height: stage.height }, configHash },
      bust: structuredClone(((entry as JsonObject).contour as JsonObject).bust),
    };
  }).sort((a, b) => {
    const x = `${a.skin}/${a.slot}/${a.attachment}`, y = `${b.skin}/${b.slot}/${b.attachment}`;
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return { chestLandmarks: rows as unknown as PublishedChestLandmarks };
}
