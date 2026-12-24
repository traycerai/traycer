/**
 * Which peer a mounted composer's draft session is with: the pool for a
 * team's computer, the computer itself for a person's and for a team's whose
 * Traycer is older.
 *
 * Real: both hooks, the coordinator, the sessions, the composer draft store,
 * the host clients, the host directory and the negotiated manifests. Faked:
 * the draft methods, and the app's wiring to the computer and to the pool.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { useDraftMirrorForHost } from "@/hooks/drafts/use-draft-mirror-for-host";
import { useDraftPlacePeer } from "@/hooks/drafts/use-draft-place-peer";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  flushDraftMirrorSessions,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  draftKindRigs,
  type DraftKindRig,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import {
  draftQueryWrapper,
  forgetDraftComputers,
  registerDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  cloudDocumentFor,
  FakeDraftCloud,
} from "@/lib/drafts/__tests__/fake-draft-cloud";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

const COMPUTER = "host-mirror-computer";
const [, COMPOSER] = draftKindRigs(COMPUTER);

const app = vi.hoisted(() => ({
  computerClient: null as object | null,
  poolClient: null as object | null,
  stream: null as object | null,
  awake: true,
  binding: null as object | null,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => app.binding,
}));
vi.mock("@/hooks/drafts/use-pool-draft-client", () => ({
  usePoolDraftClient: () => ({ client: app.poolClient, viewer: "user-1" }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => app.computerClient,
  useHostDirectoryEntryForHostId: () => remoteEntry(COMPUTER, null),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => (app.awake ? app.stream : null),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ isReady: app.awake }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

/** The computer's own draft store. */
class FakeComputer {
  readonly drafts = new Map<string, DraftDocument>();
  listings = 0;
  readonly client: HostClient<HostRpcRegistry>;

  constructor() {
    const host = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => remoteEntry(id, null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {
          "drafts.list": () => {
            this.listings += 1;
            return {
              scopeId: "scp_computerdraftsscopeid01",
              storeId: "0b0f7c1e-0a53-4a5e-9d53-2a5f4a2c9b10",
              drafts: [...this.drafts.values()],
              tombstones: [],
              snapshotSeq: 0,
            };
          },
          "drafts.upsert": ({ draft }) => {
            const stored = cloudDocumentFor(
              COMPUTER,
              draft,
              draft.revision + 1,
            );
            this.drafts.set(draft.draftId, stored);
            return { draft: stored };
          },
        },
      }),
    });
    host.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
      }),
    );
    this.client = host.createRequesterForHostId(COMPUTER);
  }
}

let cloud: FakeDraftCloud;
let computer: FakeComputer;

/** Lets effects run and the calls in flight be answered. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

function mountMirror() {
  return renderHook(() => useDraftMirrorForHost(COMPUTER), {
    wrapper: draftQueryWrapper(),
  });
}

async function typeAndSave(rig: DraftKindRig, text: string): Promise<string> {
  // A later edit than the one before, as any typing is.
  await vi.advanceTimersByTimeAsync(1_000);
  const draftId = rig.type(COMPUTER, text);
  await act(async () => {
    const flushed = flushDraftMirrorSessions(null);
    await vi.advanceTimersByTimeAsync(0);
    await flushed;
  });
  return draftId;
}

/** The computer's handshake, with or without the method newer ones serve. */
async function handshake(traycer: "current" | "older"): Promise<void> {
  act(() => {
    recordNegotiatedHostManifest(COMPUTER, {
      "drafts.list": { major: 2, minor: 2 },
      ...(traycer === "current"
        ? { "drafts.findFiles": { major: 1, minor: 0 } }
        : {}),
    });
  });
  await settle();
}

function textOf(document: DraftDocument | null | undefined): string | null {
  return document ? COMPOSER.textOf(document) : null;
}

beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  cloud = new FakeDraftCloud("user-1");
  computer = new FakeComputer();
  const transportKey = remoteAwareOwnerIdentityKey(
    remoteEntry(COMPUTER, null),
    "user-1",
  );
  if (transportKey === null) throw new Error("the computer has no transport");
  app.stream = {
    client: fakeDraftStreamClient(),
    transportKey,
    pin: () => undefined,
    unpin: () => undefined,
  } satisfies HostStreamClientBinding;
  app.computerClient = computer.client;
  app.poolClient = cloud.client;
  app.binding = { hostClient: cloud.hostClient };
  app.awake = true;
});

afterEach(() => {
  cleanup();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  resetNegotiatedManifests();
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("a team's computer", () => {
  beforeEach(() => {
    registerDraftComputers(
      new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
    );
  });

  it("is served by the pool until it answers as an older one, and again once updated", async () => {
    const view = renderHook(
      () => useDraftPlacePeer(COMPUTER, computer.client),
      { wrapper: draftQueryWrapper() },
    );
    expect(view.result.current.peerHostId).toBe(POOL_HOST_ID);
    expect(view.result.current.client).toBe(cloud.client);

    await handshake("older");
    expect(view.result.current.peerHostId).toBe(COMPUTER);
    expect(view.result.current.client).toBe(computer.client);

    await handshake("current");
    expect(view.result.current.peerHostId).toBe(POOL_HOST_ID);
    expect(view.result.current.client).toBe(cloud.client);
  });

  it("carries the typed text to the older computer, and back once it is updated", async () => {
    mountMirror();
    await settle();
    const draftId = await typeAndSave(COMPOSER, "typed for the cloud");
    expect(textOf(cloud.document(draftId))).toBe("typed for the cloud");
    expect(computer.listings).toBe(0);

    await handshake("older");
    expect(textOf(computer.drafts.get(draftId))).toBe("typed for the cloud");
    expect(COMPOSER.held()).toMatchObject({
      draftId,
      numberedBy: undefined,
      unsaved: false,
    });

    await typeAndSave(COMPOSER, "typed on the older one");
    expect(textOf(computer.drafts.get(draftId))).toBe("typed on the older one");

    await handshake("current");
    expect(textOf(cloud.document(draftId))).toBe("typed on the older one");
    expect(COMPOSER.held()).toMatchObject({
      draftId,
      text: "typed on the older one",
      numberedBy: "cloud",
      unsaved: false,
    });
  });

  it("gets a session while asleep, and lists again when another composer opens", async () => {
    app.awake = false;
    mountMirror();
    await settle();
    expect(cloud.listings).toHaveLength(1);

    mountMirror();
    await settle();
    expect(cloud.listings).toHaveLength(2);
    expect(computer.listings).toBe(0);
  });
});

describe("a person's computer", () => {
  it("needs the computer itself", async () => {
    registerPersonalDraftComputers("user-1", [COMPUTER]);
    app.awake = false;
    const view = mountMirror();
    await settle();
    expect(computer.listings).toBe(0);
    expect(cloud.listings).toEqual([]);

    app.awake = true;
    view.rerender();
    await settle();
    expect(computer.listings).toBe(1);
    expect(cloud.listings).toEqual([]);
  });
});
