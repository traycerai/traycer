import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  fetchRegisteredHostsViaHttp,
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import {
  ShareFailure,
  computerOffline,
  noNetwork,
  signedOut,
} from "./share-failure";
import type { ShareSignIn } from "./share-sign-in";

/** How long one answer from a computer may take, its connection included. */
const ANSWER_TIMEOUT_MS = 30_000;

export interface ShareNetwork {
  readonly authnBaseUrl: string;
  readonly relayBaseUrl: string;
  readonly appVersion: string | null;
  readonly webSocketFactory: IStreamWebSocketFactory;
}

/**
 * The person's computers and a connection to each one a share needs: the same
 * registry read, relay, end-to-end encryption and host-only tokens the app
 * uses. Connections last as long as the sheet.
 */
export class ShareComputers {
  private entries: Promise<readonly RemoteHostDirectoryEntry[]> | null = null;
  private readonly open = new Map<
    string,
    RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>
  >();
  private readonly hostTokens;

  constructor(
    private readonly signIn: ShareSignIn,
    private readonly network: ShareNetwork,
  ) {
    this.hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (hostId, token, signal) =>
        mintHostTokenViaHttp(network.authnBaseUrl, hostId, token, signal),
      signIn: null,
      now: Date.now,
    });
  }

  list(): Promise<readonly RemoteHostDirectoryEntry[]> {
    this.entries ??= this.read().catch((error: unknown) => {
      this.entries = null;
      throw error;
    });
    return this.entries;
  }

  /** Forgets which computers were online, for a person who tries again. */
  lookAgain(): void {
    this.entries = null;
  }

  async find(hostId: string): Promise<RemoteHostDirectoryEntry | null> {
    return (await this.list()).find((row) => row.hostId === hostId) ?? null;
  }

  async request<Method extends keyof HostRpcRegistry & string>(
    entry: RemoteHostDirectoryEntry,
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const transport = await this.connect(entry);
    return transport.messenger.request(method, params, {
      authority: {
        endpoint: entry,
        bearer: await this.signIn.bearer(),
        abortSignal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
      },
      idempotencyKey: null,
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
    });
  }

  async connect(
    entry: RemoteHostDirectoryEntry,
  ): Promise<RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>> {
    if (isOffline(entry)) throw computerOffline(entry.label);
    if (hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)) {
      throw new ShareFailure(
        "no-access",
        `Update Traycer on ${entry.label}, then try again.`,
      );
    }
    const lease = await this.signIn.bearer();
    const held = this.open.get(entry.hostId);
    if (held !== undefined && !held.session.isClosed()) return held;
    const clientIdentity: FirstPartyClientIdentity = {
      kind: "mobile",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: this.network.appVersion,
    };
    let row: RemoteHostDirectoryEntry | null = entry;
    const { userId } = this.signIn;
    const transport = createRemoteHostTransport({
      hostId: entry.hostId,
      userId,
      relayAttachUrl: this.network.relayBaseUrl,
      authnBaseUrl: this.network.authnBaseUrl,
      hostPublicKey: entry.publicKey,
      hostPqPublicKey: entry.pqPublicKey,
      bearer: () => lease,
      hostTokens: this.hostTokens,
      opensReleasedWay: () => row !== null && opensReleasedWay(row, userId),
      confirmRowBeforeSignIn: (attach) =>
        confirmRowWithin(async () => {
          this.lookAgain();
          row = await this.find(entry.hostId);
        }, attach),
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: this.network.webSocketFactory,
      requestId: () => crypto.randomUUID(),
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity,
      proactiveWakeEligible: false,
    });
    if (transport === null) throw computerOffline(entry.label);
    transport.session.start();
    this.open.set(entry.hostId, transport);
    return transport;
  }

  close(): void {
    for (const transport of this.open.values()) transport.session.close();
    this.open.clear();
  }

  private async read(): Promise<readonly RemoteHostDirectoryEntry[]> {
    const { authnBaseUrl, relayBaseUrl } = this.network;
    const first = (await this.signIn.bearer()).getBearerToken();
    let answer = await fetchRegisteredHostsViaHttp(authnBaseUrl, first);
    if (answer.kind === "unauthorized") {
      await this.signIn.refresh(first);
      const second = (await this.signIn.bearer()).getBearerToken();
      answer = await fetchRegisteredHostsViaHttp(authnBaseUrl, second);
    }
    if (answer.kind === "unauthorized") throw signedOut();
    if (answer.kind === "network-error") throw noNetwork();
    return answer.response.hosts.map((host) =>
      hostListItemToDirectoryEntry(host, relayBaseUrl),
    );
  }
}

/** `unknown` is dialed: only a failed status read says it. */
export function isOffline(entry: RemoteHostDirectoryEntry): boolean {
  return entry.remoteStatus.connectivity === "offline";
}

/** A computer of the person's own, never a team's. */
export function isOwnComputer(
  entry: RemoteHostDirectoryEntry,
  userId: string,
): boolean {
  return entry.owner?.kind === "user" && entry.owner.id === userId;
}
