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
  unbindComposerDraftHost,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  draftKindRigs,
  RIG_ADDRESS,
  RIG_BLOCK_ID,
  type DraftKindRig,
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  discardInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-changing-owner";
const RIGS = draftKindRigs(COMPUTER);
const [, COMPOSER, QUESTION, NEW_CHAT] = RIGS;

/** A person's computer, which keeps and numbers its drafts itself. */
class FakeComputer {
  rows: DraftDocument[] = [];
  readonly upserts: DraftWrite[] = [];
  refusesUpserts = false;
  /** What an upsert waits for before it is answered. */
  answersAfter: Promise<void> = Promise.resolve();
  readonly client = withDraftTestRequestMethods({
    request: (method: string, params: { readonly draft: DraftWrite }) => {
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
        const draft = cloudDocumentFor(
          COMPUTER,
          params.draft,
          params.draft.revision + 1,
        );
        return this.answersAfter.then(() => ({ draft }));
      }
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

  it.each([COMPOSER, NEW_CHAT])(
    "saves a draft that is not open here, and takes what other devices do to it: $name",
    async (rig) => {
      computer.rows = [editedAt(rig.document("draft-moved", 3, "typed"), 5)];
      await openOnComputer();
      const session = await openInCloud();

      expect(cloud.document("draft-moved")).toMatchObject({ revision: 1 });
      expect(rig.held()).toMatchObject({
        text: "typed",
        hostRevision: 1,
        unsaved: false,
      });

      cloud.put(editedAt(rig.document("draft-moved", 5, "newer"), 10));
      await session.refresh();
      expect(rig.held()).toMatchObject({ text: "newer", hostRevision: 5 });

      cloud.remove("draft-moved");
      await session.refresh();
      expect(rig.held()).toBeNull();
      expect(cloud.saves).toHaveLength(1);
    },
  );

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

describe("an unsaved edit of a draft that is not open here", () => {
  function close(): void {
    unbindComposerDraftHost(RIG_ADDRESS, COMPUTER);
    unbindNewChatDraftHost(RIG_ADDRESS.epicId, COMPUTER);
  }

  /** Types into the draft and closes its chat or dialog before it is saved. */
  function typeAndClose(rig: DraftKindRig): void {
    rig.type(COMPUTER, "older, typed here");
    close();
  }

  /** Types more while the first save is unanswered, then closes. */
  async function typeOnAndClose(
    rig: DraftKindRig,
    answer: () => void,
  ): Promise<void> {
    rig.type(COMPUTER, "part one");
    await settle();
    rig.type(COMPUTER, "part one and two");
    close();
    close();
    answer();
    await vi.advanceTimersByTimeAsync(60_000);
  }

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text the cloud lists, until it is open: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      const session = await openInCloud();
      typeAndClose(rig);
      cloud.put(rig.document("draft-old", 4, "newer"));
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(cloud.saves).toEqual([]);
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });

      rig.type(COMPUTER, "typed once open");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rig.held()).toMatchObject({
        text: "typed once open",
        hostRevision: 5,
        unsaved: false,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text a refused save finds in the cloud: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      typeAndClose(rig);
      cloud.put(rig.document("draft-old", 4, "newer"));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(cloud.saves.map((save) => save.draft.revision)).toEqual([1]);
      expect(cloud.document("draft-old")).toMatchObject({ revision: 4 });
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text when it closes while the refused save is in flight: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        await answered.promise;
        return cloud.serve.save(request);
      };
      rig.type(COMPUTER, "older, typed here");
      await settle();
      expect(cloud.saves).toHaveLength(1);
      close();
      cloud.put(rig.document("draft-old", 4, "newer"));
      answered.resolve();
      await vi.advanceTimersByTimeAsync(60_000);

      const stored = cloud.document("draft-old");
      if (stored === null) throw new Error("the cloud lost the draft");
      expect(stored.revision).toBe(4);
      expect(rig.textOf(stored)).toBe("newer");
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "leaves the newer text on a person's own computer: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      const session = await openOnComputer();
      typeAndClose(rig);
      computer.rows = [rig.document("draft-old", 4, "newer")];
      await session.refresh();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(computer.upserts).toEqual([]);
      expect(rig.held()).toMatchObject({
        text: "older, typed here",
        unsaved: true,
      });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "is saved after this device's own save in the cloud: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        const answer = cloud.serve.save(request);
        await answered.promise;
        return answer;
      };
      await typeOnAndClose(rig, answered.resolve);

      const saved = cloud.document("draft-old");
      if (saved === null) throw new Error("the cloud lost the draft");
      expect(rig.textOf(saved)).toBe("part one and two");
      expect(rig.held()).toMatchObject({ unsaved: false });
    },
  );

  it.each([COMPOSER, NEW_CHAT])(
    "is saved after this device's own save on a person's computer: $name",
    async (rig) => {
      computer.rows = [rig.document("draft-old", 1, "first")];
      await openOnComputer();
      const answered = Promise.withResolvers<void>();
      computer.answersAfter = answered.promise;
      await typeOnAndClose(rig, answered.resolve);

      expect(computer.upserts.map(rig.textOf)).toEqual([
        "part one",
        "part one and two",
      ]);
      expect(rig.held()).toMatchObject({ unsaved: false });
    },
  );
});

describe("a save the cloud answers after its session was closed", () => {
  it.each([COMPOSER, NEW_CHAT])(
    "makes no copy of a draft whose id is spent: $name",
    async (rig) => {
      cloud.put(rig.document("draft-old", 1, "first"));
      await openInCloud();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        await answered.promise;
        return cloud.serve.save(request);
      };
      rig.type(COMPUTER, "typed here");
      await settle();
      expect(cloud.saves).toHaveLength(1);
      cloud.remove("draft-old");
      releaseDraftMirrorSession(COMPUTER);
      answered.resolve();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(rig.held()).toMatchObject({
        draftId: "draft-old",
        text: "typed here",
      });
    },
  );
});

describe("a question's cleared answers in the cloud", () => {
  /** Answers the question, and the cloud stores it as revision 1. */
  async function answerAndSave() {
    const session = await openInCloud();
    const draftId = QUESTION.type(COMPUTER, "answered here");
    await settle();
    expect(cloud.document(draftId)).toMatchObject({ revision: 1 });
    return { session, draftId };
  }

  it("keeps the answers another device saved since", async () => {
    const { session, draftId } = await answerAndSave();
    cloud.put(QUESTION.document(draftId, 2, "answered elsewhere"));

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await session.refresh();

    const stored = cloud.document(draftId);
    if (stored === null) throw new Error("the newer answers were removed");
    expect(stored.revision).toBe(2);
    expect(QUESTION.textOf(stored)).toBe("answered elsewhere");
    // Kept there, so it comes back here.
    expect(QUESTION.held()).toMatchObject({
      text: "answered elsewhere",
      hostRevision: 2,
    });
  });

  it("deletes them at the revision it last held when nothing is newer", async () => {
    const { draftId } = await answerAndSave();

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([{ draftId, expectedRevision: 1 }]);
    expect(cloud.document(draftId)).toBeNull();
  });

  it("sends a failed delete again at the revision it last held", async () => {
    const { draftId } = await answerAndSave();
    cloud.handlers.delete = () => {
      cloud.handlers.delete = cloud.serve.delete;
      throw draftRpcError("RPC_ERROR", "drafts.deleteForHost");
    };

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    expect(cloud.document(draftId)).toMatchObject({ revision: 1 });
    // The next listing still shows the draft, so the delete is sent again.
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.deletes).toEqual([
      { draftId, expectedRevision: 1 },
      { draftId, expectedRevision: 1 },
    ]);
    expect(cloud.document(draftId)).toBeNull();
  });
});
