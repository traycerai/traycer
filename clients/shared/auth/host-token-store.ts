// A host only ever receives a host-only token; the sign-in token only buys them at
// authn. Nothing but the token and its end is kept.
export interface HostToken {
  readonly token: string;
  /** Epoch milliseconds at which the token stops being accepted. */
  readonly expiresAtMs: number;
}

export function isUsableHostToken(
  token: HostToken | null,
  nowMs: number,
): token is HostToken {
  return token !== null && token.expiresAtMs > nowMs;
}

export type HostTokenTable = ReadonlyMap<
  string,
  ReadonlyMap<string, HostToken>
>;

export interface HostTokenChange {
  /** Only the writer's own value carries the local origin. Never persisted. */
  readonly origin?: object;
  readonly userId: string;
  readonly hostId: string;
  /**
   * The token the change replaced (`null`: none, or a removal). A copy that
   * still holds exactly this token takes the change whatever its issue
   * second, as the writer's own store did.
   */
  readonly replaced: string | null;
}

export function hostTokenSessionKey(userId: string, familyId: string): string {
  return JSON.stringify([userId, familyId]);
}

export function hostTokenSessionUser(key: string): string | null {
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) &&
      parts.length === 2 &&
      typeof parts[0] === "string" &&
      parts[0].length > 0 &&
      typeof parts[1] === "string" &&
      parts[1].length > 0 &&
      hostTokenSessionKey(parts[0], parts[1]) === key
      ? parts[0]
      : null;
  } catch {
    return null;
  }
}

interface HostTokenFileV2 {
  readonly version: 2;
  readonly sessions: Readonly<
    Record<
      string,
      Readonly<
        Record<string, { readonly token: string; readonly expiresAt: number }>
      >
    >
  >;
}

// Shared by every writer of the machine's file; a malformed entry is dropped, never repaired.
export function parseHostTokenFile(
  raw: unknown,
): Map<string, Map<string, HostToken>> {
  const table = new Map<string, Map<string, HostToken>>();
  if (raw === null || typeof raw !== "object") return table;
  const version: unknown = Reflect.get(raw, "version");
  const sessions: unknown = Reflect.get(raw, "sessions");
  if (version !== 2 || sessions === null || typeof sessions !== "object")
    return table;
  for (const [session, hosts] of Object.entries(sessions)) {
    if (
      hostTokenSessionUser(session) === null ||
      hosts === null ||
      typeof hosts !== "object"
    )
      continue;
    const forUser = new Map<string, HostToken>();
    for (const [hostId, entry] of Object.entries(hosts)) {
      if (entry === null || typeof entry !== "object") continue;
      const token: unknown = Reflect.get(entry, "token");
      const expiresAt: unknown = Reflect.get(entry, "expiresAt");
      if (
        typeof token !== "string" ||
        token.length === 0 ||
        typeof expiresAt !== "number" ||
        !Number.isFinite(expiresAt)
      )
        continue;
      forUser.set(hostId, { token, expiresAtMs: expiresAt });
    }
    if (forUser.size > 0) table.set(session, forUser);
  }
  return table;
}

export function serializeHostTokenFile(table: HostTokenTable): HostTokenFileV2 {
  const sessions: Record<
    string,
    Record<string, { readonly token: string; readonly expiresAt: number }>
  > = {};
  for (const [session, hosts] of table) {
    if (hosts.size === 0 || hostTokenSessionUser(session) === null) continue;
    const forUser: Record<
      string,
      { readonly token: string; readonly expiresAt: number }
    > = {};
    for (const [hostId, entry] of hosts)
      forUser[hostId] = { token: entry.token, expiresAt: entry.expiresAtMs };
    sessions[session] = forUser;
  }
  return { version: 2, sessions };
}
