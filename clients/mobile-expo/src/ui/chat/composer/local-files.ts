import { File } from "expo-file-system";
import { privateFolder } from "../../../native/private-folder";

/**
 * This device's copies of what drafts attach, one file per content hash. A
 * draft names its attachments by hash, so a picture or a file is still there
 * to show, send or upload again after the app restarts.
 */
const folder = privateFolder("draft-attachments");

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export function localFile(hash: string): File {
  return new File(folder, hash);
}

/** Copies `source` in and answers its sha256, in lowercase hex. */
export async function keepLocalFile(source: File): Promise<string> {
  const hash = (await source.digest("SHA-256")).toLowerCase();
  folder.create({ intermediates: true, idempotent: true });
  const target = localFile(hash);
  if (!target.exists) await source.copy(target);
  return hash;
}

/** Keeps bytes read back from a computer under the hash they were read by. */
export async function keepLocalBytes(
  hash: string,
  base64: string,
): Promise<File> {
  folder.create({ intermediates: true, idempotent: true });
  const target = localFile(hash);
  await target.write(base64, { encoding: "base64" });
  return target;
}

let swept = false;

/** Drops copies nobody has used for a month. Runs once per launch. */
export function sweepLocalFiles() {
  if (swept || !folder.exists) return;
  swept = true;
  const oldest = Date.now() - KEPT_MS;
  for (const entry of folder.list())
    if (entry instanceof File && (entry.modificationTime ?? 0) < oldest)
      entry.delete();
}
