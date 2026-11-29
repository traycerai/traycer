import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  pendingWholeLandingDraftDeleteOwner,
  resetLandingDraftRetirementsForTests,
  wholeDraftSourceWitness,
} from "@/lib/drafts/landing-draft-retirement";
import {
  retireSentWholeDraft,
  wholeLandingDraft,
} from "@/lib/drafts/save-unsent-whole-draft";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { fakeDraftStreamClient } from "./draft-mirror-test-stream";

/**
 * The pool is the only thing faked: its request surface. The accepted send
 * hands its source row to the real retirement receipt, and the real mirror's
 * bootstrap is what retries a delete the pool refused.
 */

const pool = vi.hoisted(() => ({
  request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (load) => ({
    ...(await load<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({ pool: {} }),
  }),
);
vi.mock("@/lib/host/runtime", () => ({ getAppHostClientSnapshot: () => ({}) }));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolvePoolTierHostClient: () => ({ request: pool.request }),
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 0 }),
}));

const USER = "user-accept";
const SOURCE_ID = "whole-source";

const CARD = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-card",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

function installSource(): void {
  useLandingDraftStore.getState().installLandingDraft({
    id: SOURCE_ID,
    wholeDraftAnnotations: [CARD],
    content: { type: "doc", content: [] },
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    composerMode: "chat",
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
}

function sourceWitness(): string {
  const source = wholeLandingDraft(SOURCE_ID);
  if (source === undefined) throw new Error("expected the whole source");
  return wholeDraftSourceWitness(source);
}

function deleteRequests(): ReadonlyArray<unknown> {
  return pool.request.mock.calls
    .filter((call) => call[0] === "drafts.mutateWhole")
    .map((call) => call[1]);
}

beforeEach(() => {
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: USER },
  });
  pool.request.mockReset();
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("an accepted send's whole source draft", () => {
  function mountPoolMirror(): void {
    acquireDraftMirrorSession({
      hostId: POOL_HOST_ID,
      client: { request: pool.request } as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
  }

  it("is removed at once with a durable delete obligation, and a re-mounted pool mirror's bootstrap completes a delete the pool first refused", async () => {
    pool.request.mockImplementation((method) =>
      method === "drafts.list"
        ? Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          })
        : Promise.resolve({ kind: "deleted", draftId: SOURCE_ID }),
    );
    mountPoolMirror();
    installSource();
    const witness = sourceWitness();
    pool.request.mockClear();
    pool.request.mockRejectedValueOnce(new Error("pool offline"));

    expect(retireSentWholeDraft(SOURCE_ID, witness, USER)).toBe(true);

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    await vi.waitFor(() => expect(deleteRequests()).toHaveLength(1));
    expect(deleteRequests()[0]).toEqual({ kind: "delete", draftId: SOURCE_ID });
    // The refusal leaves the id-only obligation durable.
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBe(USER);

    // A reconnect is a new mirror session; its bootstrap retries the delete.
    resetDraftMirrorCoordinatorForTests();
    mountPoolMirror();

    await vi.waitFor(() =>
      expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBeUndefined(),
    );
    expect(deleteRequests()).toEqual([
      { kind: "delete", draftId: SOURCE_ID },
      { kind: "delete", draftId: SOURCE_ID },
    ]);
  });

  it("stays when the person edited it after Send, with no delete queued or sent", () => {
    installSource();
    const witness = sourceWitness();
    useLandingDraftStore.getState().setDraftComposerMode(SOURCE_ID, "terminal");

    expect(retireSentWholeDraft(SOURCE_ID, witness, USER)).toBe(true);

    expect(wholeLandingDraft(SOURCE_ID)?.id).toBe(SOURCE_ID);
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBeUndefined();
    expect(pool.request).not.toHaveBeenCalled();
  });
});
