import { randomUUID } from "node:crypto";
import { writeJsonFileAtomic } from "./credentials-fs";

/** Separate from the WAL so a released writer cannot erase the marker. */
export function credentialsSignOutGenerationPath(
  credentialsPath: string,
): string {
  return `${credentialsPath}.sign-out.json`;
}

/**
 * Publish a fresh identity after deletion, under the same lock as the WAL.
 * Replacing the marker without reading it keeps sign-out recoverable even
 * when its previous contents are corrupt.
 */
export async function recordCredentialsSignOut(
  credentialsPath: string,
): Promise<void> {
  await writeJsonFileAtomic(
    credentialsSignOutGenerationPath(credentialsPath),
    randomUUID(),
    0o600,
  );
}
