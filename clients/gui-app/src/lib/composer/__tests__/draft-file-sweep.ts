import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  docOfFileNodes,
  fileNodeAttrs,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { reconcile } from "@/lib/composer/landing-image-gc";
import {
  imageHashKeys,
  sha256Hex,
  startDraftFileWrite,
} from "@/lib/composer/landing-image-store";

/** A file this device keeps, held by its write until `end`. */
export async function keptFile(): Promise<{
  readonly hash: string;
  readonly content: JsonContent;
  readonly end: () => void;
}> {
  const bytes = new TextEncoder().encode(crypto.randomUUID());
  const hash = await sha256Hex(bytes);
  const write = startDraftFileWrite();
  await write.put(hash, bytes);
  return {
    hash,
    content: docOfFileNodes([fileNodeAttrs({ hash, size: bytes.byteLength })]),
    end: () => write.end(),
  };
}

/**
 * Sweeps with this window's storage emptied for the pass, and put back: a hash
 * written anywhere in it keeps its bytes whatever the drafts say.
 */
export async function keptBySweep(hash: string): Promise<boolean> {
  const saved = [localStorage, sessionStorage].map((storage) => ({
    storage,
    entries: Object.entries({ ...storage }),
  }));
  for (const { storage } of saved) storage.clear();
  await reconcile();
  const kept = (await imageHashKeys()).includes(hash);
  for (const { storage, entries } of saved) {
    for (const [key, value] of entries) storage.setItem(key, String(value));
  }
  return kept;
}
