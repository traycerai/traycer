/** The grant and expiry offered to a host. The sign-in bearer stays with the client. */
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

export interface StoredHostToken extends HostToken {
  readonly credentialEpoch?: number;
}

export type HostTokenTable = ReadonlyMap<
  string,
  ReadonlyMap<string, StoredHostToken>
>;

export interface HostTokenChange {
  readonly userId: string;
  readonly hostId: string;
  /**
   * The token the change replaced (`null`: none, or a removal). A copy that
   * still holds exactly this token takes the change whatever its issue
   * second, as the writer's own store did.
   */
  readonly replaced: string | null;
}

interface HostTokenFileEntry {
  readonly token: string;
  readonly expiresAt: number;
  readonly credentialEpoch?: number;
}

interface HostTokenFileV1 {
  readonly version: 1;
  readonly users: Readonly<
    Record<string, Readonly<Record<string, HostTokenFileEntry>>>
  >;
}

// Shared by every writer of the machine's file; a malformed entry is dropped, never repaired.
export function parseHostTokenFile(
  raw: unknown,
): Map<string, Map<string, StoredHostToken>> {
  const table = new Map<string, Map<string, StoredHostToken>>();
  if (raw === null || typeof raw !== "object") return table;
  const version: unknown = Reflect.get(raw, "version");
  const users: unknown = Reflect.get(raw, "users");
  if (version !== 1 || users === null || typeof users !== "object")
    return table;
  for (const [userId, hosts] of Object.entries(users)) {
    if (hosts === null || typeof hosts !== "object") continue;
    const forUser = new Map<string, StoredHostToken>();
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
      const credentialEpoch: unknown = Reflect.get(entry, "credentialEpoch");
      forUser.set(hostId, {
        token,
        expiresAtMs: expiresAt,
        ...(typeof credentialEpoch === "number" ? { credentialEpoch } : {}),
      });
    }
    if (forUser.size > 0) table.set(userId, forUser);
  }
  return table;
}

export function serializeHostTokenFile(table: HostTokenTable): HostTokenFileV1 {
  const users: Record<string, Record<string, HostTokenFileEntry>> = {};
  for (const [userId, hosts] of table) {
    if (hosts.size === 0) continue;
    const forUser: Record<string, HostTokenFileEntry> = {};
    for (const [hostId, entry] of hosts)
      forUser[hostId] = {
        token: entry.token,
        expiresAt: entry.expiresAtMs,
        ...(entry.credentialEpoch === undefined
          ? {}
          : { credentialEpoch: entry.credentialEpoch }),
      };
    users[userId] = forUser;
  }
  return { version: 1, users };
}
