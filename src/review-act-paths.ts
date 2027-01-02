/** Pure project-relative evidence paths for retained chest review acts. */

export function retainedRigActPath(version: number, sha256: string): string {
  return `evidence/v${version}/${sha256}.act.json`;
}

export function retainedCurrentRigActPath(sha256: string): string {
  return `evidence/current-rig/${sha256}.act.json`;
}
