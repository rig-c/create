let upgradeInstallRoot: string | null = null;

export function setUpgradeInstallRoot(root: string | null): void {
  upgradeInstallRoot = root;
}

export function getUpgradeInstallRoot(): string | null {
  return upgradeInstallRoot;
}
