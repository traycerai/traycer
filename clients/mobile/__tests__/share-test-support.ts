import { vi } from "vitest";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  MuxFrameType,
  QosClass,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
} from "@traycer/protocol/host-transport/mux";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import {
  recordSnapshot,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import type { ShareNetwork } from "../src/share/share-computer";
import type { ShareItems } from "../src/share/share-sign-in";
import {
  SHARED_CONTEXT_KEY,
  SHARED_CREDENTIALS_KEY,
  type SharedContext,
} from "../src/share/shared-items";

export const AUTHN_BASE_URL = "https://authn.share.test";

export function accessToken(familyId: string, serial: number): string {
  const payload = btoa(JSON.stringify({ familyId, serial, exp: 4_102_444_800 }))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `header.${payload}.signature`;
}

export function credentials(
  userId: string,
  familyId: string,
  serial: number,
  savedAt: string,
): StoredCredentials {
  return {
    token: accessToken(familyId, serial),
    refreshToken: `refresh-${familyId}-${serial}`,
    savedAt,
    user: { id: userId, email: `${userId}@example.test`, name: userId },
  };
}

export const NO_TRACY_SETTINGS: SharedContext["tracySettings"] = {
  byHostId: {},
  other: null,
};

export const ME = "user-me";
export const MY_SIGN_IN = credentials(
  ME,
  "family-me",
  0,
  "2026-01-01T00:00:00.000Z",
);

/** The shared keychain items, as the extension reaches them. */
export class MemoryShareItems implements ShareItems {
  readonly values = new Map<string, string>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.values.get(key) ?? null);
  }

  set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  replace(
    key: string,
    expected: string | null,
    value: string,
  ): Promise<boolean> {
    if ((this.values.get(key) ?? null) !== expected) {
      return Promise.resolve(false);
    }
    this.values.set(key, value);
    return Promise.resolve(true);
  }

  signIn(value: StoredCredentials): void {
    this.values.set(SHARED_CREDENTIALS_KEY, JSON.stringify(value));
  }

  choose(choices: Omit<SharedContext, "version">): void {
    this.values.set(
      SHARED_CONTEXT_KEY,
      JSON.stringify({ version: 1, ...choices }),
    );
  }
}

export function signedInItems(tracyEnabled: boolean): MemoryShareItems {
  const items = new MemoryShareItems();
  items.signIn(MY_SIGN_IN);
  items.choose({
    userId: ME,
    tracyEnabled,
    accountContext: { type: "PERSONAL" },
    tracySettings: NO_TRACY_SETTINGS,
  });
  return items;
}

export const CHAT_SETTINGS: ChatRunSettings = {
  harnessId: "codex",
  model: "gpt-5.4",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
  ultracode: false,
};

/** What a computer says of one chat when its stream opens. */
export interface ChatState {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly canAct: boolean;
  /** `null` for a chat nobody has written in yet. */
  readonly settings: ChatRunSettings | null;
  readonly personWriteRefusal: {
    readonly code: string;
    readonly reason: string;
  } | null;
}

/**
 * `records` is the newest line, whose snapshot reaches `onRecordFrame`;
 * `windowed` is the line before it, whose snapshot reaches `onWindowedSnapshot`.
 */
export type ChatLine = "records" | "windowed";

function snapshotFrame(
  line: ChatLine,
  state: ChatState,
): Record<string, unknown> {
  const base =
    line === "records" ? recordSnapshot([]) : snapshotEnvelope([], []);
  const { snapshot } = base;
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new Error("the snapshot fixture has no snapshot");
  }
  const chat: unknown = Reflect.get(snapshot, "chat");
  if (typeof chat !== "object" || chat === null) {
    throw new Error("the snapshot fixture has no chat");
  }
  return {
    ...base,
    epicId: state.epicId,
    chatId: state.chatId,
    snapshot: {
      ...snapshot,
      chat: {
        ...chat,
        id: state.chatId,
        userId: state.ownerUserId,
        settings: state.settings,
      },
      access: {
        role: "owner",
        ownerUserId: state.ownerUserId,
        canAct: state.canAct,
      },
      personWriteRefusal: state.personWriteRefusal,
    },
  };
}

export interface SentFrame {
  readonly streamId: number;
  readonly frame: Readonly<Record<string, unknown>>;
}

export interface FakeComputer {
  readonly hostId: string;
  readonly relay: FakeRelayHost;
  row: HostListItem;
  /** Every `send` frame this computer received. */
  readonly sends: SentFrame[];
  /** Called as the chat is subscribed to, before it is answered. */
  onSubscribe: () => void;
  /** Called for each `send` frame, after it is recorded. */
  onSend: (sent: SentFrame) => void;
  serve(line: ChatLine, state: ChatState): void;
  acknowledge(
    sent: SentFrame,
    status: "accepted" | "rejected",
    reason: string | null,
  ): Promise<void>;
}

export function computer(options: {
  readonly hostId: string;
  readonly owner: HostListItem["owner"];
  readonly connectivity: "connectable" | "offline";
}): FakeComputer {
  const relay = new FakeRelayHost();
  const floor = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  relay.floorRpcManifest = floor.manifest;
  relay.optionalRpcManifest = floor.optionalManifest;
  relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
  const streams = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  relay.streamManifest = streams;

  const sends: SentFrame[] = [];
  const result: FakeComputer = {
    hostId: options.hostId,
    relay,
    sends,
    onSubscribe: () => undefined,
    onSend: () => undefined,
    row: {
      hostId: options.hostId,
      displayName: options.hostId,
      platform: "darwin",
      kind: "personal",
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("hex"),
      pqPublicKey: relay.hostPqPublicKeyWire,
      createdAt: "2026-01-01T00:00:00.000Z",
      status: {
        connectivity: options.connectivity,
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "99.0.0",
        lastSeenAt: null,
      },
      owner: options.owner,
      updatePolicy: "manual",
    },
    serve: (line, state) => {
      // A computer on the older line offers the last minor before records.
      relay.streamManifest =
        line === "records"
          ? streams
          : {
              ...streams,
              "chat.subscribe": { major: 1, minor: 82 },
            };
      relay.subscribeAnswer = snapshotFrame(line, state);
    },
    acknowledge: (sent, status, reason) =>
      relay.sendStreamFrame(
        sent.streamId,
        {
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: sent.frame.epicId,
          chatId: sent.frame.chatId,
          clientActionId: sent.frame.clientActionId,
          action: "send",
          status,
          reason,
          code: null,
          backgroundStopTaskIds: [],
        },
        null,
        QosClass.INTERACTIVE,
      ),
  };
  vi.spyOn(relay.received, "arrived").mockImplementation((message) => {
    if (message.type === MuxFrameType.SUBSCRIBE) result.onSubscribe();
    if (message.type !== MuxFrameType.STREAM_FRAME) return;
    if (message.json?.kind !== "send") return;
    const sent = { streamId: message.streamId, frame: message.json };
    sends.push(sent);
    result.onSend(sent);
  });
  return result;
}

export interface RefreshRequest {
  readonly refreshToken: string;
  readonly rotationCode: string;
}

/**
 * authn's refresh route, as far as a share meets it: each request is answered
 * with the next pair of the same login, unless its reply is to be lost.
 */
export class FakeRefresh {
  readonly requests: RefreshRequest[] = [];
  loseReplies = false;
  /** Runs while a request is in flight, before it is answered. */
  onRequest: () => void = () => undefined;

  fetch(input: RequestInfo | URL, init: RequestInit | undefined): Response {
    if (String(input) !== `${AUTHN_BASE_URL}/api/v3/auth/refresh`) {
      throw new TypeError(`unreachable: ${String(input)}`);
    }
    const body: unknown = JSON.parse(String(init?.body));
    if (typeof body !== "object" || body === null) {
      throw new Error("the refresh has no body");
    }
    this.requests.push({
      refreshToken: String(Reflect.get(body, "refreshToken")),
      rotationCode: String(Reflect.get(body, "rotationCode")),
    });
    this.onRequest();
    if (this.loseReplies) throw new TypeError("the reply was lost");
    const serial = this.requests.length;
    return json(200, {
      token: accessToken("family-me", serial),
      refreshToken: `refresh-family-me-${serial}`,
    });
  }
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), { status });
}

/**
 * authn and the relay for a set of computers: the registry read and the
 * grants, and one socket per dial to the computer its grant names.
 */
export function shareWorld(computers: readonly FakeComputer[]): {
  readonly network: ShareNetwork;
  readonly fetch: (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ) => Promise<Response>;
} {
  const webSocketFactory: IStreamWebSocketFactory = {
    create: (url, priority) => {
      const grant = new URL(url).searchParams.get("grant");
      const target = computers.find(
        (entry) => grant === `grant-${entry.hostId}`,
      );
      if (target === undefined) throw new Error(`no computer for ${url}`);
      return target.relay.factory.create(url, priority);
    },
  };
  return {
    network: {
      authnBaseUrl: AUTHN_BASE_URL,
      relayBaseUrl: "wss://relay.share.test/attach",
      appVersion: "1.0.0",
      webSocketFactory,
    },
    fetch: (input) => {
      const { pathname } = new URL(String(input));
      if (pathname === "/api/v3/hosts") {
        return Promise.resolve(
          json(200, { hosts: computers.map((entry) => entry.row) }),
        );
      }
      const route = /^\/api\/v3\/hosts\/([^/]+)\/(attach|session)-grant$/.exec(
        pathname,
      );
      if (route === null) throw new TypeError(`unreachable: ${pathname}`);
      const [, hostId, kind] = route;
      const sessionGrant = {
        session_grant: `host-token-${hostId}`,
        session_grant_expires_in: 3_600,
      };
      return Promise.resolve(
        json(
          200,
          kind === "session"
            ? sessionGrant
            : {
                grant: `grant-${hostId}`,
                role: "client",
                expires_in: 60,
                ...sessionGrant,
              },
        ),
      );
    },
  };
}
