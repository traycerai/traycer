import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { errorCode, writeJsonFileAtomic } from "./credentials-fs";

type CacheRetirement =
  | { readonly kind: "prepared"; readonly previousOwner: string }
  | { readonly kind: "owed" };

function cacheRetirementPath(credentialsPath: string): string {
  return `${credentialsPath}.chat-cache-retirement.json`;
}

function ownerDigest(userId: string): string {
  return createHash("sha256").update(userId).digest("hex");
}

export async function readChatCacheRetirement(
  credentialsPath: string,
): Promise<CacheRetirement | null> {
  let raw: string;
  try {
    raw = await readFile(cacheRetirementPath(credentialsPath), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "owed" };
  }
  if (parsed !== null && typeof parsed === "object" && "kind" in parsed) {
    if (parsed.kind === "owed") return { kind: "owed" };
    if (
      parsed.kind === "prepared" &&
      "previousOwner" in parsed &&
      typeof parsed.previousOwner === "string" &&
      /^[a-f0-9]{64}$/.test(parsed.previousOwner)
    )
      return { kind: "prepared", previousOwner: parsed.previousOwner };
  }
  return { kind: "owed" };
}

export function chatCacheRetirementIsOwed(
  retirement: CacheRetirement,
  currentUserId: string | null,
): boolean {
  return (
    retirement.kind === "owed" ||
    currentUserId === null ||
    retirement.previousOwner !== ownerDigest(currentUserId)
  );
}

/** Called under the credentials lock before an account-changing WAL apply. */
export async function prepareChatCacheRetirement(
  credentialsPath: string,
  previousUserId: string | null,
): Promise<void> {
  const current = await readChatCacheRetirement(credentialsPath);
  if (current?.kind === "owed") return;
  // Keep an already-landed departure owed even if this new write returns
  // to the original owner. Older clients rewriting the WAL leave this record
  // alone, and the live credential owner still determines whether it landed.
  const next: CacheRetirement | null =
    current !== null
      ? chatCacheRetirementIsOwed(current, previousUserId)
        ? { kind: "owed" }
        : null
      : previousUserId !== null
        ? { kind: "prepared", previousOwner: ownerDigest(previousUserId) }
        : null;
  if (next !== null)
    await writeJsonFileAtomic(
      cacheRetirementPath(credentialsPath),
      next,
      0o600,
    );
}

/** Called under the credentials lock only after the cache directory is gone. */
export function acknowledgeChatCacheRetirement(
  credentialsPath: string,
): Promise<void> {
  return rm(cacheRetirementPath(credentialsPath), { force: true });
}
