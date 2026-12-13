import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * The person a saved draft or a parked window belongs to, as this device
 * stores it: a hash of the account id, never the id. The same value as the
 * credentials file's `credentialAccountHash`, so the desktop's main process
 * and a renderer name one person alike.
 */
export function accountOwnerKey(accountId: string): string {
  return bytesToHex(sha256(utf8ToBytes(accountId))).slice(0, 16);
}
