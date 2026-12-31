import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/ws-protocol";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "../../test-fixtures/authenticated-user";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../ws-stream-factory";
import { resetStreamMethodSupportMemo } from "../stream-method-support-registry";
import { resetNegotiatedStreamVersions } from "../negotiated-stream-version-registry";
import { WsStreamClient } from "../ws-stream-client";

// Exercise the shipped offer by default. Only the pinned-client case narrows
// it to reproduce a peer that cannot consume state@2.
const served = vi.hoisted(() => ({
  majors: null as readonly number[] | null,
}));
vi.mock("../served-stream-majors", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../served-stream-majors")>();
  return {
    get CLIENT_SERVED_STREAM_MAJORS() {
      return served.majors === null
        ? actual.CLIENT_SERVED_STREAM_MAJORS
        : {
            ...actual.CLIENT_SERVED_STREAM_MAJORS,
            "epic.state.subscribe": served.majors,
          };
    },
  };
});

const STATE = "epic.state.subscribe";
const INDEX = "epic.index.subscribe";
const V1_LATEST = hostStreamRpcRegistry[STATE][1].latestMinor;
const V2_LATEST = hostStreamRpcRegistry[STATE][2].latestMinor;

class StubSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly textSent: Record<string, unknown>[] = [];

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.textSent.push(JSON.parse(data) as Record<string, unknown>);
    }
  }

  close(_code: number, _reason: string): void {}

  /** Opens, then acknowledges with the client's own manifest but for the state entry. */
  ack(stateEntry: ManifestMethodEntry): void {
    this.onopen?.({ type: "open" });
    const open = this.textSent[0] as {
      manifest: Record<string, ManifestMethodEntry>;
    };
    this.onmessage?.({
      type: "text",
      data: JSON.stringify({
        kind: "openAck",
        manifest: { ...open.manifest, [STATE]: stateEntry },
      }),
    });
  }

  drop(): void {
    this.onclose?.({ code: 1006, reason: "lost", wasClean: false });
  }

  fatal(code: string, reason: string, retryable: boolean): void {
    this.onmessage?.({
      type: "text",
      data: JSON.stringify({
        kind: "fatalError",
        details: {
          code,
          reason,
          retryable,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
    });
  }

  get subscribes(): Record<string, unknown>[] {
    return this.textSent.filter((frame) => frame.kind === "subscribe");
  }
}

const DUAL_HOST: ManifestMethodEntry = {
  major: 2,
  minor: V2_LATEST,
  supportedMajors: [1, 2],
  nonCanonicalVersions: [{ major: 1, minor: V1_LATEST }],
};

interface Opened {
  readonly sockets: StubSocket[];
  readonly negotiated: () => SchemaVersion | null;
  readonly provided: (SchemaVersion | null)[];
  readonly fatal: { code: string | null };
  readonly close: () => void;
}

function open(
  minimum: SchemaVersion,
  method: typeof STATE | typeof INDEX,
): Opened {
  const sockets: StubSocket[] = [];
  const factory: IStreamWebSocketFactory = {
    create: () => {
      const socket = new StubSocket();
      sockets.push(socket);
      return socket;
    },
  };
  const fixture = createAuthenticatedUserFixture(undefined);
  const ctx = createRequestContext({
    identity: identityFromAuthenticatedUser(fixture),
    bearerToken: "t",
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => mockLocalHostEntry,
    hostId: mockLocalHostEntry.hostId,
    bearer: () => ctx.credentials,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 10_000,
    openAckTimeoutMs: 10_000,
    pingIntervalMs: 60_000,
    pongTimeoutMs: 120_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
  const provided: (SchemaVersion | null)[] = [];
  const fatal: { code: string | null } = { code: null };
  const session =
    method === INDEX
      ? client.subscribeWithParamsProvider(INDEX, () => ({ epicId: "task-a" }))
      : client.subscribeWithParamsProviderAtVersion(
          STATE,
          minimum,
          (version) => {
            provided.push(version);
            return { epicId: "task-a", resume: null };
          },
        );
  session.onStatusChange((status, reason) => {
    if (status === "closed" && reason?.kind === "fatalError") {
      fatal.code = reason.details.code;
    }
  });
  return {
    sockets,
    negotiated: () => session.getNegotiatedSchemaVersion(),
    provided,
    fatal,
    close: () => client.close("state line test complete"),
  };
}

describe("WsStreamClient epic.state.subscribe line selection", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    resetNegotiatedStreamVersions();
    resetStreamMethodSupportMemo();
    served.majors = null;
  });

  it("opens on the lower line the minimum asks for, declaring and telling the provider the lesser maximum", () => {
    const opened = open({ major: 1, minor: 0 }, STATE);
    opened.sockets[0].ack({
      ...DUAL_HOST,
      nonCanonicalVersions: [{ major: 1, minor: 3 }],
    });

    expect(opened.sockets[0].subscribes).toEqual([
      {
        kind: "subscribe",
        method: STATE,
        schemaVersion: { major: 1, minor: 3 },
        params: { epicId: "task-a", resume: null },
      },
    ]);
    expect(opened.provided).toEqual([{ major: 1, minor: 3 }]);
    opened.close();
  });

  it("opens on the canonical line when the minimum asks for it", () => {
    const opened = open({ major: 2, minor: 0 }, STATE);
    opened.sockets[0].ack(DUAL_HOST);

    expect(opened.sockets[0].textSent[0]).toMatchObject({
      kind: "open",
      manifest: { [STATE]: DUAL_HOST },
    });
    expect(opened.sockets[0].subscribes[0]).toMatchObject({
      schemaVersion: { major: 2, minor: V2_LATEST },
    });
    expect(opened.provided).toEqual([{ major: 2, minor: V2_LATEST }]);
    opened.close();
  });

  it("retries a dropped artifact index once and stops when the kept task answers NOT_FOUND", () => {
    const opened = open({ major: 1, minor: 0 }, INDEX);
    try {
      opened.sockets[0].ack(DUAL_HOST);
      expect(opened.sockets[0].subscribes).toMatchObject([{ method: INDEX }]);
      opened.sockets[0].fatal(
        "STREAM_DROPPED",
        "Artifact index source is no longer available",
        true,
      );
      vi.advanceTimersByTime(1_000);

      expect(opened.sockets).toHaveLength(2);
      opened.sockets[1].ack(DUAL_HOST);
      expect(opened.sockets[1].subscribes).toMatchObject([{ method: INDEX }]);
      opened.sockets[1].fatal("NOT_FOUND", "Task does not exist", false);

      expect(opened.fatal.code).toBe("NOT_FOUND");
      vi.advanceTimersByTime(60_000);
      expect(opened.sockets).toHaveLength(2);
    } finally {
      opened.close();
    }
  });

  it("selects again on the reopened socket, and a host that lost its evidence is refused with no SUBSCRIBE", () => {
    const opened = open({ major: 1, minor: 0 }, STATE);
    opened.sockets[0].ack(DUAL_HOST);
    opened.sockets[0].drop();
    vi.advanceTimersByTime(1_000);

    expect(opened.sockets).toHaveLength(2);
    opened.sockets[1].ack({ ...DUAL_HOST, nonCanonicalVersions: undefined });

    expect(opened.fatal.code).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
    expect(opened.sockets[1].subscribes).toEqual([]);
    expect(opened.sockets[1].textSent.at(-1)?.kind).toBe("fatalError");
    expect(opened.provided).toEqual([{ major: 1, minor: V1_LATEST }]);
    opened.close();
  });

  it("reopens at the new socket's own lower maximum: provider, wire and session version agree", () => {
    const opened = open({ major: 1, minor: 0 }, STATE);
    opened.sockets[0].ack(DUAL_HOST);
    expect(opened.negotiated()).toEqual({ major: 1, minor: V1_LATEST });
    opened.sockets[0].drop();
    vi.advanceTimersByTime(1_000);
    opened.sockets[1].ack({
      ...DUAL_HOST,
      nonCanonicalVersions: [{ major: 1, minor: 2 }],
    });

    expect(opened.sockets[1].subscribes[0]).toMatchObject({
      schemaVersion: { major: 1, minor: 2 },
    });
    expect(opened.provided).toEqual([
      { major: 1, minor: V1_LATEST },
      { major: 1, minor: 2 },
    ]);
    expect(opened.negotiated()).toEqual({ major: 1, minor: 2 });
    opened.close();
  });

  it.each<{
    readonly name: string;
    readonly host: ManifestMethodEntry;
    readonly minimum: SchemaVersion;
  }>([
    {
      name: "the minimum is above the host's maximum on the line",
      host: { ...DUAL_HOST, nonCanonicalVersions: [{ major: 1, minor: 2 }] },
      minimum: { major: 1, minor: 3 },
    },
    {
      name: "the host offers only the canonical major",
      host: { major: 2, minor: 0, supportedMajors: [2] },
      minimum: { major: 1, minor: 0 },
    },
    {
      name: "the host offers a future major outside the app's offer",
      host: { major: 3, minor: 0, supportedMajors: [3] },
      minimum: { major: 2, minor: 0 },
    },
    {
      name: "the host's evidence names the canonical major again",
      host: { ...DUAL_HOST, nonCanonicalVersions: [{ major: 2, minor: 0 }] },
      minimum: { major: 1, minor: 0 },
    },
  ])("refuses an initial open with no SUBSCRIBE when $name", (scenario) => {
    const opened = open(scenario.minimum, STATE);
    opened.sockets[0].ack(scenario.host);

    expect(opened.fatal.code).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
    expect(opened.sockets[0].subscribes).toEqual([]);
    expect(opened.provided).toEqual([]);
    opened.close();
  });

  it("refuses a line the client's own offer lacks, and still serves the pinned one", () => {
    served.majors = [1];
    const refused = open({ major: 2, minor: 0 }, STATE);
    refused.sockets[0].ack(DUAL_HOST);
    expect(refused.fatal.code).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
    expect(refused.sockets[0].subscribes).toEqual([]);
    refused.close();

    const pinned = open({ major: 1, minor: 0 }, STATE);
    pinned.sockets[0].ack({ major: 1, minor: 4 });
    expect(pinned.fatal.code).toBeNull();
    expect(pinned.sockets[0].subscribes[0]).toMatchObject({
      schemaVersion: { major: 1, minor: 4 },
    });
    expect(pinned.provided).toEqual([{ major: 1, minor: 4 }]);
    pinned.close();
  });
});
