import { isRecord } from "../refresh-request";

/**
 * The one stored sign-in every page of a web address shares: the dashboard and
 * the web app, which ship on different days. A plain JSON entry in
 * `localStorage`. Rules for builds of different ages:
 *
 * - A reader accepts `v: 1` and `v: 2` and ignores fields it does not know. A
 *   writer that rotates the pair keeps the number and copies those fields.
 * - `v: 2` is a sign-in tied to this browser's key (`browser-key.ts`): only a
 *   build that can sign may use it.
 * - A change that a build must understand before it may refresh gets a higher
 *   `v`.
 * - A build that finds a higher `v` never writes, deletes or refreshes. The
 *   read throws {@link SlotTooNewError}; it does not answer "signed out".
 *
 * The dashboard's own type check reaches this file, so it may import only leaf
 * files, and no `zod`: the dashboard would bundle a second copy.
 */
export const WEB_SESSION_KEY = "traycer-web-session";

/** `StoredCredentials` plus the retry code of a refresh not yet answered. */
export interface WebSession {
  readonly token: string;
  readonly refreshToken: string;
  /** ISO time. */
  readonly savedAt: string;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  };
  readonly rotationCode: string | null;
}

export interface WebSessionRecord {
  readonly v: 1 | 2;
  /**
   * `null` means signed out. The entry stays, so "signed out on purpose" can be
   * told from "never here".
   */
  readonly session: WebSession | null;
}

/** The slot was written by a newer build; this one must leave it alone. */
export class SlotTooNewError extends Error {
  constructor(readonly version: number) {
    super("The stored sign-in was written by a newer version of Traycer.");
    this.name = "SlotTooNewError";
  }
}

/**
 * The record in a stored value, with any unknown fields still on it, or `null`
 * when the value is not one. Throws {@link SlotTooNewError} on a higher `v`.
 */
export function parseWebSessionRecord(raw: string): WebSessionRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (typeof value.v === "number" && value.v > 2) {
    throw new SlotTooNewError(value.v);
  }
  return isWebSessionRecord(value) ? value : null;
}

function isWebSessionRecord(value: unknown): value is WebSessionRecord {
  if (!isRecord(value) || (value.v !== 1 && value.v !== 2)) return false;
  const session = value.session;
  if (session === null) return true;
  return (
    isRecord(session) &&
    typeof session.token === "string" &&
    session.token.length > 0 &&
    typeof session.refreshToken === "string" &&
    typeof session.savedAt === "string" &&
    isRecord(session.user) &&
    typeof session.user.id === "string" &&
    typeof session.user.email === "string" &&
    typeof session.user.name === "string" &&
    (session.rotationCode === null || typeof session.rotationCode === "string")
  );
}
