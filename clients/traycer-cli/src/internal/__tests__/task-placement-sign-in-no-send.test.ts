import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import {
  MuxFrameType,
  SESSION_CAPABILITY_RESUME,
} from "@traycer/protocol/host-transport/mux";
import { RemoteSession } from "@traycer/protocol/host-transport/remote/session";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { CliError, CLI_ERROR_CODES } from "../../runner/errors";
import { PLAIN_DISPATCH, hostRpcWroteNoRequest } from "../host-rpc";
import {
  HOST_CONNECT_WAIT_MS,
  openTaskPlacement,
  readTaskCloud,
} from "../task-placement";
import { sandboxWakeReady } from "../../../../shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { hostRow, summary } from "./task-cloud-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));
const USER_ID = "placement-no-send-user";
const TOKEN_A = "opaque-placement-sign-in";
const TOKEN_B = unsignedJwt({ familyId: "replacement-family", generation: 2 });
let home = "";

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("@traycer/protocol/config/paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: async () => {
      const fixture = createAuthenticatedUserFixture({});
      return {
        kind: "valid" as const,
        user: { ...fixture, user: { ...fixture.user, id: USER_ID } },
      };
    },
  };
});
vi.mock("../host-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-rpc")>();
  return { ...actual, resolveEndpoint: vi.fn(async () => null) };
});
vi.mock("../cli-websocket", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-websocket")>();
  return {
    ...actual,
    createCliStreamWebSocketFactory: () => {
      if (relayFactory.current === null)
        throw new Error("synthetic relay factory missing");
      return relayFactory.current;
    },
  };
});

async function saveToken(token: string): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken: `refresh-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: {
        id: USER_ID,
        email: "placement-no-send@example.test",
        name: "No Send",
      },
    },
    0,
  );
}

function createRequest() {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: "placement-no-send-epic",
      title: "No-send regression",
      initialUserPrompt: "Sign-in changed before create",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "placement-no-send@example.test",
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: "placement-no-send-chat",
      parentId: null,
      hostId: "placement-no-send-host",
      title: "No-send regression",
      workspaceMode: "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: "placement-no-send-message",
        clientActionId: "placement-no-send-action",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Sign-in changed before create" },
              ],
            },
          ],
        },
        sender: { type: "user", userId: USER_ID },
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "full_access",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        accountContext: { type: "PERSONAL" },
      },
    },
    owner: null,
  });
}

beforeEach(async () => {
  relayFactory.current = null;
  home = await mkdtemp(join(tmpdir(), "task-placement-sign-in-no-send-"));
  paths.credentials = join(home, "credentials.json");
  await saveToken(TOKEN_A);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  relayFactory.current = null;
  await rm(home, { recursive: true, force: true });
});

describe("task placement sign-in rejection before create dispatch", () => {
  it("preserves no-request evidence when relay recovery finds a new login", async () => {
    const relay = new FakeRelayHost();
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    relayFactory.current = relay.factory;
    const attachBearers: string[] = [];
    const refreshBearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/attach-grant")) {
          attachBearers.push(bearer);
          if (bearer === `Bearer ${TOKEN_A}`)
            return Response.json({ error: "expired" }, { status: 401 });
          return Response.json({
            grant: "placement-no-send-relay-grant",
            role: "client",
            expires_in: 3600,
            session_grant: "placement-no-send-host-token",
            session_grant_expires_in: 3600,
          });
        }
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshBearers.push(bearer);
          return Response.json({
            token: TOKEN_B,
            refreshToken: `refresh-${TOKEN_B}`,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    const cloud = await readTaskCloud({
      token: TOKEN_A,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const placement = await openTaskPlacement(
      cloud,
      hostRow("placement-no-send-host", "No Send", {
        publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      }),
    );
    try {
      let caught: unknown;
      try {
        await placement.request("epic.create", createRequest(), PLAIN_DISPATCH);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CliError);
      expect(caught).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "traycer: sign in again with `traycer login`, then retry.",
      });
      expect(hostRpcWroteNoRequest(caught)).toBe(true);
      expect(attachBearers).toEqual([`Bearer ${TOKEN_A}`]);
      expect(refreshBearers).toEqual([`Bearer ${TOKEN_A}`]);
      expect(relay.openDecisions).toEqual([]);
      expect(relay.unaryRequests).toEqual([]);
    } finally {
      placement.close();
    }
  });
});

const HOST_ID = "placement-no-send-host";
const WAKE_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
const WAKE_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
const BOUND_MS = 15_000;
const BASE_AT = 1_791_000_010_000;
const readyWake = summary({
  id: "sbx_1",
  hostId: HOST_ID,
  state: "awake",
  wakeOperationId: WAKE_A,
  guestConfigured: true,
  capacityWaitSupported: true,
  lastTransitionAt: BASE_AT,
});
const later = BASE_AT + 1;

/** What the sandbox list says once the wake was lost, by how. */
const WAKE_CHANGES: ReadonlyArray<{
  readonly name: string;
  readonly row: SandboxSummary;
}> = [
  {
    name: "a cancellation back to rest",
    row: {
      ...readyWake,
      state: "stopped",
      failureCode: "capacity-wait-cancelled",
      lastTransitionAt: later,
    },
  },
  {
    name: "a replacement wake B",
    row: { ...readyWake, wakeOperationId: WAKE_B, lastTransitionAt: later },
  },
  {
    name: "a guest setup reversal",
    row: { ...readyWake, guestConfigured: false, lastTransitionAt: later },
  },
  {
    name: "a lost wake identity",
    row: { ...readyWake, wakeOperationId: undefined, lastTransitionAt: later },
  },
];

class BoundExceeded extends Error {}

/** A settled outcome, or the bound itself as a failure of the test. */
async function withinBound<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new BoundExceeded(`${what} did not settle`)),
          BOUND_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function openWakePlacement(mode: "ready" | "held" | "resumable") {
  const relay = new FakeRelayHost();
  const manifests = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  relay.floorRpcManifest = manifests.manifest;
  relay.optionalRpcManifest = manifests.optionalManifest;
  if (mode !== "ready") relay.stallOpenIndex = 0;
  if (mode === "resumable")
    relay.openAckCapabilities = [SESSION_CAPABILITY_RESUME];
  relay.unaryResult = {
    roomInfo: null,
    task: null,
    initialTurnStarted: false,
  };
  relayFactory.current = relay.factory;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname.endsWith("/attach-grant"))
        return Response.json({
          grant: "placement-no-send-relay-grant",
          role: "client",
          expires_in: 3600,
          session_grant: "placement-no-send-host-token",
          session_grant_expires_in: 3600,
        });
      return Response.json({}, { status: 404 });
    }),
  );
  // The wake evidence the final proof reads, as the sandbox list would.
  const evidence: { current: SandboxSummary | null } = { current: readyWake };
  const proofs = {
    started: 0,
    completed: Promise.withResolvers<void>(),
    /** Holds the Nth proof (1-based) after it has entered. */
    hold: null as {
      n: number;
      entered: PromiseWithResolvers<void>;
      release: PromiseWithResolvers<void>;
    } | null,
  };
  const confirm = async (signal: AbortSignal | null): Promise<void> => {
    proofs.started += 1;
    const n = proofs.started;
    signal?.throwIfAborted();
    if (proofs.hold?.n === n) {
      proofs.hold.entered.resolve();
      await proofs.hold.release.promise;
      signal?.throwIfAborted();
    }
    const row = evidence.current;
    if (
      row === null ||
      row.id !== readyWake.id ||
      row.hostId !== readyWake.hostId ||
      row.environmentId !== readyWake.environmentId ||
      row.lastTransitionAt < readyWake.lastTransitionAt ||
      !sandboxWakeReady(row, WAKE_A)
    )
      throw new Error("the sandbox wake is no longer ready");
    if (n === 1) proofs.completed.resolve();
  };
  const cloud = await readTaskCloud({
    token: TOKEN_A,
    userId: USER_ID,
    authnBaseUrl: "https://authn.test",
  });
  const placement = await openTaskPlacement(cloud, {
    ...hostRow(HOST_ID, "No Send", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
    }),
    confirmSandboxWake: confirm,
  });
  return { relay, placement, evidence, proofs };
}

const createFrames = (relay: FakeRelayHost): number =>
  relay.unaryRequests.filter((request) => request.method === "epic.create")
    .length;

/** The failure the request ended with, or undefined if it was sent. A bound overrun fails the test. */
async function endedWith(request: Promise<unknown>): Promise<unknown> {
  try {
    await withinBound(request, "the create");
    return undefined;
  } catch (error) {
    if (error instanceof BoundExceeded) throw error;
    return error;
  }
}

function expectRejectedBeforeAnyFrame(
  relay: FakeRelayHost,
  error: unknown,
): void {
  expect(
    createFrames(relay),
    `create frames per connection: ${JSON.stringify(relay.unaryRequestConnectionIds)}`,
  ).toBe(0);
  expect(error).toBeInstanceOf(Error);
  expect(hostRpcWroteNoRequest(error)).toBe(true);
}

describe("a remote task placement re-proves the sandbox wake before the first create frame", () => {
  it.each(WAKE_CHANGES)(
    "sends no create frame when $name lands between placement and send",
    async ({ row }) => {
      const { relay, placement, evidence } = await openWakePlacement("ready");
      try {
        evidence.current = row;

        const error = await endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );

        expectRejectedBeforeAnyFrame(relay, error);
      } finally {
        placement.close();
      }
    },
  );

  it.each(WAKE_CHANGES)(
    "sends no create frame when $name lands after the proof while the attach is held, then released",
    async ({ row }) => {
      const { relay, placement, evidence, proofs } =
        await openWakePlacement("held");
      try {
        const request = endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );
        await withinBound(proofs.completed.promise, "the first proof");
        await withinBound(relay.waitForOpenCount(1), "the held attach");
        evidence.current = row;
        await relay.releaseStalledOpens();

        expectRejectedBeforeAnyFrame(relay, await request);
      } finally {
        placement.close();
      }
    },
  );

  it("sends exactly one create frame for the matching ready wake A after a held attach is released", async () => {
    const { relay, placement, proofs } = await openWakePlacement("held");
    try {
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(proofs.completed.promise, "the first proof");
      await withinBound(relay.waitForOpenCount(1), "the held attach");
      await relay.releaseStalledOpens();
      expect(await request).toBeUndefined();

      expect(relay.unaryResponses).toEqual([
        { method: "epic.create", error: null },
      ]);
      expect(
        createFrames(relay),
        `create frames per connection: ${JSON.stringify(relay.unaryRequestConnectionIds)}`,
      ).toBe(1);
    } finally {
      placement.close();
    }
  });

  it.each(WAKE_CHANGES)(
    "sends no create frame when $name lands after the first held connection drops and a second attach opens",
    async ({ row }) => {
      const { relay, placement, evidence, proofs } =
        await openWakePlacement("held");
      try {
        const request = endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );
        await withinBound(proofs.completed.promise, "the first proof");
        await withinBound(relay.waitForOpenCount(1), "the held attach");
        evidence.current = row;
        relay.dropCurrentConnection();
        await withinBound(relay.waitForOpenCount(2), "the second attach");

        expectRejectedBeforeAnyFrame(relay, await request);
      } finally {
        placement.close();
      }
    },
  );

  it("redials within the original budget after the first attach drops before its openAck, for the matching ready wake A: zero frames on the first connection and exactly one, answered, on the second", async () => {
    const { relay, placement, proofs } = await openWakePlacement("held");
    try {
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(proofs.completed.promise, "the first proof");
      await withinBound(relay.waitForOpenCount(1), "the held attach");
      relay.dropCurrentConnection();
      await withinBound(relay.waitForOpenCount(2), "the second attach");
      const error = await request;

      expect(error).toBeUndefined();
      expect(createFrames(relay)).toBe(1);
      // Connection indexes in the order they opened: none on the first.
      expect(relay.unaryRequestConnectionIds).toEqual([1]);
      expect(relay.unaryResponses).toEqual([
        { method: "epic.create", error: null },
      ]);
    } finally {
      placement.close();
    }
  });

  describe("a settings RPC succeeded on the placement, then the connection dropped and reattached while idle", () => {
    const MODEL_REQUEST = {
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
    } as const;

    /** The settings read answers; epic.create falls through to the relay's default. */
    async function afterASettingsRead() {
      const placed = await openWakePlacement("ready");
      placed.relay.unaryResponseFor = () => ({
        result: { harnessId: "codex", profileId: null, models: [] },
        error: null,
      });
      await withinBound(
        placed.placement.request(
          "agent.listHarnessModels",
          MODEL_REQUEST,
          PLAIN_DISPATCH,
        ),
        "the settings read",
      );
      placed.relay.unaryResponseFor = null;
      return placed;
    }

    /** The idle session's connection drops, and the reattachment has happened. */
    async function afterAnIdleDrop() {
      const placed = await afterASettingsRead();
      placed.relay.dropCurrentConnection();
      await withinBound(placed.relay.waitForOpenCount(2), "the reattachment");
      return placed;
    }

    it("writes no create frame, and fails as a no-request, when replacement B shows by the time the reattached placement is used", async () => {
      const { relay, placement, evidence } = await afterAnIdleDrop();
      try {
        const replacement = WAKE_CHANGES.find(
          (change) => change.name === "a replacement wake B",
        );
        if (replacement === undefined) throw new Error("no replacement case");
        evidence.current = replacement.row;

        const error = await endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );

        expectRejectedBeforeAnyFrame(relay, error);
      } finally {
        placement.close();
      }
    });

    it("writes no create frame, and fails as a no-request, after a drop that followed an attachment, even though ready A still matches", async () => {
      const { relay, placement } = await afterAnIdleDrop();
      try {
        const error = await endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );

        expectRejectedBeforeAnyFrame(relay, error);
      } finally {
        placement.close();
      }
    });

    it("sends exactly one create frame, answered, for matching ready A on an uninterrupted settings read then create", async () => {
      const { relay, placement } = await afterASettingsRead();
      try {
        const error = await endedWith(
          placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
        );

        expect(error).toBeUndefined();
        expect(createFrames(relay)).toBe(1);
        expect(relay.unaryResponses).toContainEqual({
          method: "epic.create",
          error: null,
        });
      } finally {
        placement.close();
      }
    });
  });

  it("writes no delayed frame when an un-negotiated host detach and reattach between the entry and the release of the held post-attach proof", async () => {
    const { relay, placement, proofs } = await openWakePlacement("held");
    const hold = {
      n: 2,
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    };
    proofs.hold = hold;
    try {
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(proofs.completed.promise, "the first proof");
      await withinBound(relay.waitForOpenCount(1), "the held attach");
      await relay.releaseStalledOpens();
      await withinBound(hold.entered.promise, "the second proof");
      // The host goes away and comes back while the proof is still held.
      relay.sendHostAttachment("host_detached");
      relay.sendHostAttachment("host_attached");
      hold.release.resolve();

      expectRejectedBeforeAnyFrame(relay, await request);
    } finally {
      // A held proof must not outlive the test.
      hold.release.resolve();
      placement.close();
    }
  });

  it("writes no delayed frame when a negotiated, masked host detach and reattach completes its RESUME while the post-attach proof is held", async () => {
    const attached = Promise.withResolvers<void>();
    const subscribe = RemoteSession.prototype.subscribeHostAttached;
    const listeners = new Set<() => void>();
    const edges = vi
      .spyOn(RemoteSession.prototype, "subscribeHostAttached")
      .mockImplementation(
        function (this: typeof RemoteSession.prototype, listener) {
          listeners.add(listener);
          const off = subscribe.call(this, listener);
          return () => {
            listeners.delete(listener);
            off();
          };
        },
      );
    const { relay, placement, proofs } = await openWakePlacement("resumable");
    const hold = {
      n: 2,
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    };
    proofs.hold = hold;
    try {
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(proofs.completed.promise, "the first proof");
      await withinBound(relay.waitForOpenCount(1), "the held attach");
      await relay.releaseStalledOpens();
      await withinBound(hold.entered.promise, "the second proof");
      // Both peers advertised session.resume on the open that attached.
      expect(relay.openCapabilities[0]).toContain(SESSION_CAPABILITY_RESUME);
      const session = edges.mock.contexts[0];
      if (!(session instanceof RemoteSession))
        throw new Error("missing client attachment observer");
      const off = subscribe.call(session, attached.resolve);
      // The host goes away and comes back inside the mask; the client resumes.
      relay.sendHostAttachment("host_detached");
      expect(session.isReady()).toBe(true);
      expect(session.isHostAttached()).toBe(false);
      relay.sendHostAttachment("host_attached");
      await withinBound(
        attached.promise,
        "the client's resumed attachment",
      ).finally(off);
      expect(session.isHostAttached()).toBe(true);
      expect(relay.openBearers).toHaveLength(1);
      expect(relay.resumes).toHaveLength(1);
      hold.release.resolve();

      expectRejectedBeforeAnyFrame(relay, await request);
      expect(listeners.size).toBe(0);
    } finally {
      edges.mockRestore();
      // A held proof must not outlive the test.
      hold.release.resolve();
      placement.close();
    }
  });

  it("fails closed, writing no request, when the connection drops while the post-attach proof is held", async () => {
    const { relay, placement, proofs } = await openWakePlacement("held");
    try {
      proofs.hold = {
        n: 2,
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      };
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(proofs.completed.promise, "the first proof");
      await withinBound(relay.waitForOpenCount(1), "the held attach");
      await relay.releaseStalledOpens();
      // The gate was really reached, with evidence still A.
      await withinBound(proofs.hold.entered.promise, "the second proof");
      relay.dropCurrentConnection();
      proofs.hold.release.resolve();

      expectRejectedBeforeAnyFrame(relay, await request);
    } finally {
      placement.close();
    }
  });

  it.each(["caller abort", "attachment timeout"])(
    "writes no request on %s during a held attach, even after release",
    async (ending) => {
      const { relay, placement, proofs } = await openWakePlacement("held");
      const deadline = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const clock = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) =>
          ms === HOST_CONNECT_WAIT_MS ? deadline.signal : timeout(ms),
        );
      try {
        const caller = new AbortController();
        const request = endedWith(
          placement.request("epic.create", createRequest(), {
            ...PLAIN_DISPATCH,
            signal: caller.signal,
          }),
        );
        await withinBound(proofs.completed.promise, "the first proof");
        await withinBound(relay.waitForOpenCount(1), "the held attach");
        if (ending === "caller abort") caller.abort();
        else deadline.abort();
        const error = await request;
        await relay.releaseStalledOpens();

        expectRejectedBeforeAnyFrame(relay, error);
      } finally {
        clock.mockRestore();
        placement.close();
      }
    },
  );

  it("does not replay or call a request unsent once its frame went out and the connection dropped before any answer", async () => {
    const { relay, placement } = await openWakePlacement("ready");
    try {
      relay.silentMethods.add("epic.create");
      const arrived = relay.received.next(
        (message) =>
          message.type === MuxFrameType.REQUEST &&
          message.json?.method === "epic.create",
      );
      const request = endedWith(
        placement.request("epic.create", createRequest(), PLAIN_DISPATCH),
      );
      await withinBound(arrived, "the create frame");
      relay.dropCurrentConnection();
      const error = await request;

      expect(error).toBeInstanceOf(Error);
      expect(hostRpcWroteNoRequest(error)).toBe(false);
      expect(
        createFrames(relay),
        `create frames per connection: ${JSON.stringify(relay.unaryRequestConnectionIds)}`,
      ).toBe(1);
    } finally {
      placement.close();
    }
  });
});
