import { join } from "node:path";
import { z } from "zod";

/**
 * Which Traycer app is installed beside this host: the client generation it
 * speaks (`CURRENT_CLIENT_COMPATIBILITY_EPOCH`) and the program it runs from.
 *
 * Desktop writes it at every launch. The CLI reads it before it installs a
 * host, because a host that updates itself runs the CLI without the app: that
 * CLI would otherwise place a host that refuses the app on the same computer.
 *
 * `executablePath` is what retires the record. An app that was removed leaves
 * the file behind, and a computer without the app must not be held back by it.
 */
const DESKTOP_APP_RECORD_FILENAME = "desktop-app.json";

export interface DesktopAppRecord {
  readonly compatibilityEpoch: number;
  readonly executablePath: string;
}

const desktopAppRecordSchema = z.object({
  v: z.literal(1),
  compatibilityEpoch: z.number().int().positive(),
  executablePath: z.string().min(1),
});

/** The record's path, given the host runtime home that contains it. */
export function desktopAppRecordPath(hostHomeDir: string): string {
  return join(hostHomeDir, DESKTOP_APP_RECORD_FILENAME);
}

export function serializeDesktopAppRecord(record: DesktopAppRecord): string {
  return `${JSON.stringify({ v: 1, ...record }, null, 2)}\n`;
}

/** `null` for anything that is not a well-formed `v: 1` record. Never throws. */
export function parseDesktopAppRecord(text: string): DesktopAppRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = desktopAppRecordSchema.safeParse(value);
  if (!parsed.success) return null;
  const { compatibilityEpoch, executablePath } = parsed.data;
  return { compatibilityEpoch, executablePath };
}
