import { createHash } from "node:crypto";

// The staging names `cli upgrade` uses, written from their documented shape
// rather than imported: fixed length, whatever the live binary is called.
//
//   .traycer-cli-staged-<digest>.<stage><ext>
//   digest = first 32 hex characters of
//            sha256(JSON.stringify([live basename, version, platform key]))

export const STAGED_PREFIX = ".traycer-cli-staged-";

export type StagingStage = "download" | "ready";

export function stagedName(opts: {
  readonly liveName: string;
  readonly version: string;
  readonly platformKey: string;
  readonly stage: StagingStage;
}): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([opts.liveName, opts.version, opts.platformKey]))
    .digest("hex")
    .slice(0, 32);
  const extension = process.platform === "win32" ? ".exe" : "";
  return `${STAGED_PREFIX}${digest}.${opts.stage}${extension}`;
}

export function isStagedFile(name: string, stage: StagingStage): boolean {
  return name.startsWith(STAGED_PREFIX) && name.includes(`.${stage}`);
}
