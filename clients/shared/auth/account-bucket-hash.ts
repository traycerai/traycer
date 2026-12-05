import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** The account bucket hash used by the credential WAL and desktop files. */
export function accountBucketHash(accountId: string): string {
  return bytesToHex(sha256(utf8ToBytes(accountId))).slice(0, 16);
}
