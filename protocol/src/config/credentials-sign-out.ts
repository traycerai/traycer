import { readFileSync, statSync } from "node:fs";
import { errorCode, writeJsonFileAtomic } from "./credentials-fs";

/** Separate from the WAL so a released writer cannot erase the generation. */
export function credentialsSignOutGenerationPath(
  credentialsPath: string,
): string {
  return `${credentialsPath}.sign-out.json`;
}

/** Zero represents the credentials store before its first recorded sign-out. */
export function readCredentialsSignOutGeneration(
  credentialsPath: string,
): number {
  const path = credentialsSignOutGenerationPath(credentialsPath);
  if (statSync(path, { throwIfNoEntry: false }) === undefined) return 0;
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return 0;
    throw error;
  }
  const generation: unknown = JSON.parse(raw);
  if (
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  ) {
    throw new Error("Invalid credentials sign-out generation");
  }
  return generation;
}

/** Publish after the deletion, under the same credentials lock as the WAL. */
export async function recordCredentialsSignOut(
  credentialsPath: string,
): Promise<void> {
  const generation = readCredentialsSignOutGeneration(credentialsPath) + 1;
  if (!Number.isSafeInteger(generation)) {
    throw new Error("Credentials sign-out generation exhausted");
  }
  await writeJsonFileAtomic(
    credentialsSignOutGenerationPath(credentialsPath),
    generation,
    0o600,
  );
}
