/**
 * A computer's drafts move when its owner changes: a team's are kept, and
 * numbered, in the person's cloud, a person's on the computer itself.
 *
 * Real: the coordinator, the sessions and the draft stores. Faked: the pool's
 * three draft methods and the computer's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import {
  acquireDraftMirrorSession,
  draftMirrorSessionCountForTests,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  draftKindRigs,
  RIG_ADDRESS,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import {
  forgetDraftComputers,
  registerDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  cloudDocumentFor,
  draftRpcError,
  FakeDraftCloud,
} from "@/lib/drafts/__tests__/fake-draft-cloud";
import {
  landingDocument,
  replicaDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { draftPlaceKind } from "@/lib/drafts/draft-place-kind";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-changing-owner";
const RIGS = draftKindRigs(COMPUTER);

/** A person's computer, which keeps and numbers its drafts itself. */
class FakeComputer {
  rows: DraftDocument[] = [];
  readonly upserts: DraftWrite[] = [];
  readonly deletes: string[] = [];
  refusesUpserts = false;
  readonly client = withDraftTestRequestMethods({
    request: (
      method: string,
      params: { readonly draft: DraftWrite; readonly draftId: string },
    ) => {
      if (method === "drafts.list")
        return Promise.resolve({
          drafts: this.rows,
          tombstones: [],
          snapshotSeq: 0,
          scopeId: null,
        });
      if (method === "drafts.upsert") {
        if (this.refusesUpserts) return Promise.reject(new Error("offline"));
        this.upserts.push(params.draft);
        return Promise.resolve({
          draft: cloudDocumentFor(
            COMPUTER,
            params.draft,
            params.draft.revision + 1,
          ),
        });
      }
      if (method === "drafts.delete") this.deletes.push(params.draftId);
      return Promise.resolve({ deleted: true });
    },
  });
}

let cloud: FakeDraftCloud;
let computer: FakeComputer;

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** The computer is the person's own, and its session has listed it. */
async function openOnComputer() {
  registerPersonalDraftComputers("user-1", [COMPUTER]);
  return acquireOnComputer();
}

async function acquireOnComputer() {
  // The stream opens once the listing is applied.
  const subscribed = vi.fn();
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: computer.client as never,
    streamClient: signallingDraftStreamClient(subscribed),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await vi.waitFor(() => expect(subscribed).toHaveBeenCalled());
  await settle();
  return session;
}

/** The computer is a team's, and its session has listed the cloud. */
async function openInCloud() {
  registerDraftComputers(
    new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
  );
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: cloud.client,
    streamClient: null,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  // A Start page row is installed on a later turn of the clock.
  let listed = false;
  void session.refresh().then(() => {
    listed = true;
  });
  await vi.waitFor(() => expect(listed).toBe(true));
  return session;
}

function editedAt(
  document: DraftDocument,
  lastTouchedAt: number,
): DraftDocument {
  return { ...document, lastTouchedAt };
}

/** A Start page draft as either place lists it. */
function startDraft(
  draftId: string,
  revision: number,
  text: string,
  lastTouchedAt: number,
): DraftDocument {
  return editedAt(
    {
      ...landingDocument(draftId, revision, text),
      ownerHostId: COMPUTER,
      adoption: { state: "adopted", hostId: COMPUTER },
    },
    lastTouchedAt,
  );
}

function row(draftId: string) {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

function textOf(draftId: string): string {
  const content = row(draftId)?.content;
  return content === undefined ? "" : JSON.stringify(content);
}

beforeEach(installDraftStorageLock);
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
  binding.current = { hostClient: cloud.hostClient };
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftBlobTransportForTests();
  forgetDraftComputers();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
  vi.useRealTimers();
});

describe("a change of the place a computer's drafts are kept", () => {
  it.each(RIGS)(
    "takes the cloud's revision 1 over the computer's 40: $name",
    async (rig) => {
      computer.rows = [
        editedAt(rig.document("draft-moved", 40, "from the computer"), 5),
      ];
      await openOnComputer();
      expect(rig.held()).toMatchObject({ hostRevision: 40 });

      cloud.put(editedAt(rig.document("draft-moved", 1, "from the cloud"), 10));
      await openInCloud();

      expect(rig.held()).toMatchObject({
        text: "from the cloud",
        hostRevision: 1,
        numberedBy: "cloud",
      });
    },
  );

  it.each(RIGS)(
    "takes the computer's revision 1 over the cloud's 40: $name",
    async (rig) => {
      cloud.put(editedAt(rig.document("draft-moved", 40, "from the cloud"), 5));
      await openInCloud();
      expect(rig.held()).toMatchObject({
        hostRevision: 40,
        numberedBy: "cloud",
      });

      computer.rows = [
        editedAt(rig.document("draft-moved", 1, "from the computer"), 10),
      ];
      await openOnComputer();

      expect(rig.held()).toMatchObject({
        text: "from the computer",
        hostRevision: 1,
        numberedBy: undefined,
      });
    },
  );

  it("keeps the later edit, saves what the new place lacks and drops what it calls deleted", async () => {
    const ids = ["later-here", "tied", "unsaved", "absent", "deleted"];
    computer.rows = ids.map((id) => startDraft(id, 40, `${id} computer`, 5));
    computer.refusesUpserts = true;
    await openOnComputer();
    useLandingDraftStore
      .getState()
      .setDraftContent("unsaved", typed("typed and unsaved"), null);
    await settle();

    cloud.put(startDraft("later-here", 1, "older in the cloud", 3));
    cloud.put(startDraft("tied", 1, "tied in the cloud", 5));
    cloud.put(startDraft("unsaved", 1, "newer in the cloud", 1e15));
    cloud.remove("deleted");
    await openInCloud();
    // The unsaved one is sent first as new, then on the revision it was told.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(textOf("later-here")).toContain("later-here computer");
    expect(textOf("tied")).toContain("tied in the cloud");
    expect(textOf("unsaved")).toContain("typed and unsaved");
    expect(row("deleted")).toBeUndefined();
    const sent = (draftId: string) =>
      cloud.saves
        .filter((save) => save.draft.draftId === draftId)
        .map((save) => save.draft.revision);
    expect(sent("later-here")).toEqual([1]);
    expect(sent("tied")).toEqual([]);
    expect(sent("unsaved")).toEqual([0, 1]);
    expect(sent("absent")).toEqual([0]);
    expect(sent("deleted")).toEqual([]);
  });

  it("asks the cloud about a draft the computer lacks and removes only a deleted one", async () => {
    cloud.put(startDraft("deleted", 1, "deleted", 5));
    cloud.put(startDraft("still-live", 1, "still live", 5));
    await openInCloud();
    cloud.remove("deleted");

    const asked = cloud.listings.length;
    await openOnComputer();

    expect(cloud.listings.slice(asked).map((listing) => listing.held)).toEqual([
      [
        { draftId: "deleted", revision: 1 },
        { draftId: "still-live", revision: 1 },
      ],
    ]);
    expect(row("deleted")).toBeUndefined();
    expect(row("still-live")).toBeDefined();
    expect(computer.upserts.map((draft) => draft.draftId)).toEqual([
      "still-live",
    ]);
  });

  it("removes nothing while the cloud cannot be asked, and asks again", async () => {
    cloud.put(startDraft("deleted", 1, "deleted", 5));
    await openInCloud();
    cloud.remove("deleted");
    cloud.handlers.list = () => {
      throw draftRpcError("RPC_ERROR", "drafts.listForHost");
    };

    await openOnComputer();
    expect(row("deleted")).toBeDefined();
    expect(computer.upserts).toEqual([]);

    cloud.handlers.list = cloud.serve.list;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row("deleted")).toBeUndefined();
    expect(computer.upserts).toEqual([]);
  });

  it("neither saves nor renumbers a read-only copy", async () => {
    computer.rows = [
      replicaDocument("replica-draft", 40, RIG_ADDRESS, COMPUTER),
    ];
    await openOnComputer();
    expect(useComposerDraftStore.getState().drafts).not.toEqual({});

    await openInCloud();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.saves).toEqual([]);
    expect(Object.values(useComposerDraftStore.getState().drafts)).toEqual([
      expect.objectContaining({
        draftId: "replica-draft",
        hostRevision: 40,
        generation: 0,
      }),
    ]);
  });

  it("does not bring a sent message back once a team's computer turned out to keep drafts itself", async () => {
    const [, , , newChat] = RIGS;
    const inCloud = await openInCloud();
    const draftId = newChat.type(COMPUTER, "a message");
    await inCloud.flush([draftId]);
    expect(cloud.document(draftId)).not.toBeNull();

    // It wakes, and its Traycer is an older one.
    recordNegotiatedHostManifest(COMPUTER, {
      "drafts.list": { major: 2, minor: 2 },
    });
    await acquireOnComputer();
    useNewConversationModalStore
      .getState()
      .clearDraft(RIG_ADDRESS.epicId, null);
    await settle();
    expect(computer.deletes).toEqual([draftId]);
    expect(cloud.document(draftId)).toBeNull();

    // The next run of the app, before the computer has answered it.
    resetNegotiatedManifests();
    expect(draftPlaceKind(COMPUTER)).toBe("host");
  });

  it("swaps the session in place and keeps every lease on it", async () => {
    const first = await openOnComputer();
    const second = await openInCloud();
    expect(second).not.toBe(first);
    const third = await openOnComputer();
    expect(third).not.toBe(second);
    expect(draftMirrorSessionCountForTests()).toBe(1);

    releaseDraftMirrorSession(COMPUTER);
    releaseDraftMirrorSession(COMPUTER);
    expect(draftMirrorSessionCountForTests()).toBe(1);
    releaseDraftMirrorSession(COMPUTER);
    expect(draftMirrorSessionCountForTests()).toBe(0);
  });
});
