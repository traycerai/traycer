import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { isErrnoException } from "../runner/errors";

/** Whose place in the feed a cursor keeps: a shell's, or one named by hand. */
export interface NotificationCursorKey {
  readonly kind: "shell" | "name";
  readonly value: string;
}

const notificationCursorSchema = z.object({
  entryIds: z.array(z.string()),
});

/** Hashed, so the file name carries neither the account id nor a chosen name. */
export function notificationCursorPath(
  dir: string,
  userId: string,
  key: NotificationCursorKey,
): string {
  const name = createHash("sha256")
    .update([userId, key.kind, key.value].join("\0"))
    .digest("hex");
  return join(dir, `${name}.json`);
}

/**
 * The entries already shown, or `null` when there is no usable record: the
 * caller then starts from what is visible now.
 */
export async function readNotificationCursor(
  path: string,
): Promise<ReadonlySet<string> | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const cursor = notificationCursorSchema.safeParse(parsed);
  return cursor.success ? new Set(cursor.data.entryIds) : null;
}

export async function writeNotificationCursor(
  path: string,
  entryIds: ReadonlySet<string>,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, JSON.stringify({ entryIds: [...entryIds] }));
}
