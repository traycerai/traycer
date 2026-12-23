import { createHash } from "node:crypto";

/**
 * Names a bearer without holding it: what main keeps about a credential past
 * its use, so a heap dump or a log of the map is no credential.
 */
export function bearerFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
