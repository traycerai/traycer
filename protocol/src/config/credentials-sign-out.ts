import { randomUUID } from "node:crypto";
import { withCredentialsWrites, writeJsonFileAtomic } from "./credentials-fs";

export const EPOCHS_PER_SIGN_OUT_GENERATION = 2 ** 24;

export function nextSignOutEpoch(epoch: number): number {
  return (
    (Math.floor(epoch / EPOCHS_PER_SIGN_OUT_GENERATION) + 1) *
    EPOCHS_PER_SIGN_OUT_GENERATION
  );
}

/** Legacy sign-out signal retained for hosts that read the separate marker. */
export function credentialsSignOutGenerationPath(
  credentialsPath: string,
): string {
  return `${credentialsPath}.sign-out.json`;
}

/**
 * Publish for marker-only hosts once the WAL has committed the sign-out.
 * This write cannot defer recovery or consume the required WAL's disk reserve.
 */
export async function recordCredentialsSignOut(
  credentialsPath: string,
): Promise<void> {
  try {
    await withCredentialsWrites(undefined, () =>
      writeJsonFileAtomic(
        credentialsSignOutGenerationPath(credentialsPath),
        randomUUID(),
        0o600,
      ),
    );
  } catch {
    // The WAL already holds the sign-out even if this name cannot be replaced.
  }
}
