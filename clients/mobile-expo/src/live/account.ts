import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { OpenFrameBearerSource } from "@traycer-clients/shared/auth/bearer-source";
import type { RequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { hostDirectoryEntryNeedsUpdate } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  fetchRegisteredHostsViaHttpWithSignal,
  hostListItemToDirectoryEntry,
  isConfirmedTransportRefusal,
  isRemoteHostDirectoryEntry,
  type HostListFetchResult,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/index";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { subscribeChatSessionWakeRetry } from "@/lib/chats/chat-session-wake-retry";
import { buildRawHostMessengerForTarget } from "@/lib/host/host-messenger";
import { openDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import type { Account, AccountLink, ComputerClient } from "../client";
import { AccountError } from "./account-error";
import {
  createDesk,
  openRemote,
  type RemoteLink,
  type StartedSession,
} from "./computer";
import { forgetChatKinds } from "./reference/chat-title-kinds";
import { endChats, type ChatLine } from "./sessions";
import { hostDirectory } from "./directory/hosts";
import { onHistoryChange } from "./directory/organization/view";
import { createPeers } from "./peers";
import { keepAccessRenewed } from "./token-renewals";
import { createAccountReads } from "../ui/settings/accountReads";

/** One sign-in, and what ends or renews it. */
export interface AccountSource {
  readonly userId: string;
  readonly authnBaseUrl: string;
  readonly relayBaseUrl: string;
  readonly poolBaseUrl: string;
  /** Aborts when the sign-in ends. Everything opened for it ends then. */
  readonly signal: AbortSignal;
  readonly credentials: OpenFrameBearerSource;
  /** Signs in to computers, and says when the phone wakes or changes network. */
  readonly runnerHost: IRunnerHost;
  /** Recovers a connection whose token was refused. */
  readonly revalidator: StreamAuthRevalidator;
  onBearerRotated(listener: () => void): () => void;
  /** Says when the sign-in is renewed, late, or no longer confirmed. */
  readonly signIn: RequestContextProvider;
  /** Reads the plan, teams and name again: they changed on another device. */
  rereadSignIn(): Promise<unknown>;
  signOut(): Promise<void>;
}

interface Link {
  readonly remote: RemoteLink;
  close(): void;
}

const cloudName = "Traycer cloud";

const serverMessage = {
  "signed-out": "Sign out and sign in again.",
  offline: "Couldn’t load computers. Try again.",
  unavailable: "That computer is no longer available.",
  "host-too-old": "Update Traycer on that computer to open it here.",
} as const;

function accountError(code: keyof typeof serverMessage): AccountError {
  return new AccountError(code, serverMessage[code]);
}

export function openAccount(source: AccountSource): Account {
  const { userId, authnBaseUrl, relayBaseUrl, signal, credentials } = source;
  const active = () => !signal.aborted;
  const open = new Set<ComputerClient>();
  const accountLink: AccountLink = {
    userId,
    authnBaseUrl,
    relayBaseUrl,
    signal,
    getBearerToken: () => (active() ? credentials.getBearerToken() : null),
  };
  // The newest list of computers, whoever read it. A connection moves to its
  // computer's new address as soon as a list has it.
  let entries: readonly RemoteHostDirectoryEntry[] = [];
  const entryListeners = new Set<() => void>();
  function takeEntries(next: readonly RemoteHostDirectoryEntry[]): void {
    entries = next;
    for (const listener of [...entryListeners]) listener();
  }

  async function readHosts(): Promise<HostListFetchResult> {
    const token = accountLink.getBearerToken();
    return token === null
      ? { kind: "unauthorized" }
      : fetchRegisteredHostsViaHttpWithSignal(authnBaseUrl, token, signal);
  }

  /**
   * A refused list does not end the sign-in, which only its own check can do.
   * So the token is checked, renewed if need be, and the list read once more.
   */
  async function readDirectory(): Promise<readonly RemoteHostDirectoryEntry[]> {
    let result = await readHosts();
    if (result.kind === "unauthorized" && active()) {
      await source.revalidator.revalidateForReconnect();
      result = await readHosts();
    }
    if (result.kind === "unauthorized" || !active())
      throw accountError("signed-out");
    if (result.kind !== "ok") throw accountError("offline");
    takeEntries(
      result.response.hosts.map((row) =>
        hostListItemToDirectoryEntry(row, relayBaseUrl),
      ),
    );
    return entries;
  }

  /**
   * The reference's own rule: only a computer the server is sure is away is
   * not tried. One it cannot tell about, or lost a moment ago, may answer.
   */
  const mayAnswer = (entry: RemoteHostDirectoryEntry): boolean =>
    !isConfirmedTransportRefusal(entry, hasReadyRemoteSession(entry.hostId));

  const entryOf = (hostId: string): RemoteHostDirectoryEntry | null =>
    entries.find((entry) => entry.hostId === hostId) ?? null;

  function sessionTo(target: HostDirectoryEntry): StartedSession {
    const built = buildRawHostMessengerForTarget<HostRpcRegistry>({
      target,
      resolveTarget: entryOf,
      confirmRowBeforeSignIn: (attach) =>
        confirmRowWithin(async () => {
          await readDirectory();
        }, attach),
      registry: hostRpcRegistry,
      bearer: () => (active() ? credentials : null),
      cloudAuthorized: active,
      auth: source.revalidator,
      authnBaseUrl,
      hostTokens: source.runnerHost.hostTokens,
      requestId: () => globalThis.crypto.randomUUID(),
      userId,
    });
    if (built?.remoteTransport == null) throw accountError("unavailable");
    return built.remoteTransport.session;
  }

  /** The reference's own stream connection, with all that keeps it alive. */
  function openStream(target: HostDirectoryEntry) {
    const live = () =>
      target.kind === "pool" ? target : (entryOf(target.hostId) ?? target);
    return openDurableStreamTransport({
      target: live(),
      userId,
      endpoint: () => dialableHostEndpoint(live()),
      hostVersion: () => live().version,
      bearer: () => (active() ? credentials : null),
      auth: source.revalidator,
      runnerHost: source.runnerHost,
      subscribeBearerRotation: (listener) => source.onBearerRotated(listener),
      subscribeCloudVerdictChange: (listener) =>
        source.signIn.onCloudVerdictChanged(listener),
      subscribeEndpointChange(listener) {
        const entry = () => listener();
        entryListeners.add(entry);
        return () => void entryListeners.delete(entry);
      },
      // The lists here follow the connection's own state.
      notifyRecoveredForNamedHost: () => undefined,
    });
  }

  function link(target: HostDirectoryEntry): Link {
    const session = sessionTo(target);
    const stream = openStream(target);
    try {
      const { remote, close } = openRemote(
        session,
        stream.wsStreamClient,
        target.hostId,
        userId,
      );
      return {
        remote,
        close() {
          stream.close();
          close();
        },
      };
    } catch (error) {
      stream.close();
      throw error;
    }
  }

  // One connection to Traycer cloud for the sign-in, however many computers
  // ask for it.
  const poolEntry = poolHostDirectoryEntry(source.poolBaseUrl);
  let cloudLink: Link | null = null;
  function pool(): RemoteLink | null {
    if (cloudLink !== null || poolEntry === null || !active())
      return cloudLink?.remote ?? null;
    cloudLink = link(poolEntry);
    return cloudLink.remote;
  }

  keepAccessRenewed({
    userId,
    signIn: source.signIn,
    runnerHost: source.runnerHost,
    signal,
  });
  const stopWakeRetry = subscribeChatSessionWakeRetry(source.runnerHost);
  signal.addEventListener(
    "abort",
    () => {
      stopWakeRetry();
      endChats();
      for (const computer of [...open]) computer.dispose();
      cloudLink?.close();
      cloudLink = null;
      entries = [];
      entryListeners.clear();
      forgetChatKinds();
      retireAllRemoteSessions();
    },
    { once: true },
  );

  const accountReads = createAccountReads(
    authnBaseUrl,
    accountLink.getBearerToken,
    signal,
  );

  const onAuthError = () => void source.revalidator.revalidateForReconnect();

  /**
   * A computer's place in the app: its connection, its chats, and the other
   * computers reached from it, which all end with it.
   */
  function computerOver(options: {
    readonly name: string;
    readonly connection: Link;
    readonly line: Omit<ChatLine, "locateRow">;
    /** The computer the app works through, or `null` when this is it. */
    readonly home: ComputerClient | null;
  }): ComputerClient {
    const { name, connection, line, home } = options;
    const { close, ...desk } = createDesk(connection.remote, line);
    const peers = createPeers((id) => connect(id, home ?? computer));
    const copied = new Map<string, ComputerClient>();
    let stopList: () => void = () => undefined;
    let stopChanges: () => void = () => undefined;
    const computer: ComputerClient = {
      ...desk,
      ...(home === null ? {} : { home }),
      name,
      remote: connection.remote,
      account: accountLink,
      accountReads,
      pool,
      peer: peers.keep,
      borrow: peers.borrow,
      copies(id) {
        if (!open.has(computer)) return null;
        const existing = copied.get(id);
        if (existing !== undefined) return existing;
        const copy = cloudFor(
          id,
          entryOf(id)?.label ?? cloudName,
          home ?? computer,
        );
        if (copy !== null) copied.set(id, copy);
        return copy;
      },
      dispose() {
        if (!open.delete(computer)) return;
        stopList();
        stopChanges();
        close();
        connection.close();
        peers.close();
        for (const copy of copied.values()) copy.dispose();
        copied.clear();
      },
    };
    open.add(computer);
    const list = hostDirectory(computer);
    stopList = list.subscribe(() => {
      const read = list
        .getSnapshot()
        .hosts.flatMap(({ entry }) =>
          entry !== null && isRemoteHostDirectoryEntry(entry) ? [entry] : [],
        );
      if (read.length > 0) takeEntries(read);
    });
    if (home === null)
      stopChanges = onHistoryChange(computer, (change) => {
        if (change === "every-list" && active())
          void source.rereadSignIn().catch(() => undefined);
      });
    return computer;
  }

  /** The chats of `hostId`, read from Traycer cloud's copies of them. */
  function cloudFor(
    hostId: string,
    name: string,
    home: ComputerClient | null,
  ): ComputerClient | null {
    const remote = pool();
    if (remote === null || poolEntry === null) return null;
    return computerOver({
      name,
      home,
      // The connection is the sign-in's, and outlives every reader of it.
      connection: { remote, close: () => undefined },
      line: {
        hostId,
        servingHostId: POOL_HOST_ID,
        userId,
        scopeKey: JSON.stringify([userId, POOL_HOST_ID, hostId]),
        openStream: () => openStream(poolEntry),
        onAuthError,
      },
    });
  }

  /** Reads the list again only for a computer it does not show as reachable. */
  async function reachable(hostId: string): Promise<RemoteHostDirectoryEntry> {
    const known = entryOf(hostId);
    if (known !== null && mayAnswer(known)) return known;
    await readDirectory();
    const entry = entryOf(hostId);
    if (entry === null || !mayAnswer(entry)) throw accountError("unavailable");
    return entry;
  }

  async function connect(
    hostId: string,
    home: ComputerClient | null,
  ): Promise<ComputerClient> {
    const entry = await reachable(hostId);
    if (!active()) throw accountError("signed-out");
    if (hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION))
      throw accountError("host-too-old");
    return computerOver({
      name: entry.label,
      home,
      connection: link(entry),
      line: {
        hostId,
        servingHostId: hostId,
        userId,
        scopeKey: JSON.stringify([userId, entry.publicKey, entry.websocketUrl]),
        openStream: () => openStream(entry),
        onAuthError,
      },
    });
  }

  return {
    userId,
    async computers() {
      const rows = await readDirectory();
      return rows.flatMap((row) =>
        row.sandbox === null &&
        row.owner?.kind === "user" &&
        row.owner.id === userId
          ? [
              {
                hostId: row.hostId,
                name: row.label,
                connectable: mayAnswer(row),
              },
            ]
          : [],
      );
    },
    connect: (hostId) => connect(hostId, null),
    cloud: () => cloudFor(POOL_HOST_ID, cloudName, null),
    signOut: () => source.signOut(),
  };
}
