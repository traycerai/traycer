export const REMOVAL_REQUIREMENT = {
  method: "lifecycle.claimShutdown",
  version: { major: 1, minor: 4 },
} as const;

export function supportsCooperativeStop(platform: NodeJS.Platform): boolean {
  return platform === "darwin" || platform === "linux" || platform === "win32";
}
