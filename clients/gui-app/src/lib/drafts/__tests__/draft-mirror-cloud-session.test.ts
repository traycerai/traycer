import { checkedLandingHost } from "./checked-landing-host";
/**
 * The session for a team's computer, whose drafts are the person's cloud rows.
 *
 * Real: the coordinator, the session, the four draft stores, the host client's
 * routing and queueing. Faked: the pool's three draft methods.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftWrite } from "@traycer/protocol/host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  bindLandingAdoptionHost,
  resetDraftMirrorCoordinatorForTests,
  submitComposerDraft,
} from "@/lib/drafts/draft-mirror-coordinator";
import type { DraftMirrorSession } from "@/lib/drafts/draft-mirror-session";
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
import { startImageWrite } from "@/lib/composer/landing-image-store";
import {
  fakeDraftStreamClient,
  signallingDraftStreamClient,
} from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  discardInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  applyLandingHostDocuments,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-team-computer";
const RIGS = draftKindRigs(COMPUTER);
const [LANDING, COMPOSER, QUESTION, NEW_CHAT] = RIGS;

let cloud: FakeDraftCloud;

/** Lets the calls in flight be answered, without time passing. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function openSession() {
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: cloud.client,
    streamClient: null,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await settle();
  return session;
}

/** Types a draft and waits for its save to be answered. */
async function typeAndSave(
  session: DraftMirrorSession,
  rig: DraftKindRig,
  text: string,
): Promise<string> {
  const draftId = rig.type(COMPUTER, text);
  await session.flush([draftId]);
  return draftId;
}

function savesOf(draftId: string) {
  return cloud.saves.filter((save) => save.draft.draftId === draftId);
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
  binding.current = { hostClient: cloud.hostClient };
  registerDraftComputers(
    new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
  );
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

describe("a cloud session's listing", () => {
  it("leaves a draft saved or deleted while it ran as this device has it", async () => {
    const session = await openSession();
    const saved = await typeAndSave(session, COMPOSER, "first");
    const deleted = await typeAndSave(session, LANDING, "to delete");
    // The listing answers with the cloud as it was when it was asked.
    const listing = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      const before = cloud.serve.list({ ...request, held: [] });
      await listing.promise;
      return before;
    };
    const refreshed = session.refresh();
    await settle();

    COMPOSER.type(COMPUTER, "second");
    await session.flush([saved]);
    await session.deleteOnHostOutcome(deleted, null);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    listing.resolve();
    await refreshed;

    expect(COMPOSER.held()).toMatchObject({
      draftId: saved,
      text: "second",
      hostRevision: 2,
      unsaved: false,
    });
    expect(LANDING.held()).toBeNull();
    // The stale listing still showed the deleted draft as live.
    expect(cloud.deletes.map(({ draftId }) => draftId)).toEqual([deleted]);
  });

  it("keeps a held draft that it leaves out, until a tombstone names it", async () => {
    const session = await openSession();
    const draftId = await typeAndSave(session, COMPOSER, "kept");
    cloud.handlers.list = (request) => ({
      ...cloud.serve.list(request),
      drafts: [],
      unchanged: [],
      tombstones: [],
    });
    await session.refresh();
    expect(COMPOSER.held()).toMatchObject({
      draftId,
      text: "kept",
      hostRevision: 1,
    });

    cloud.handlers.list = cloud.serve.list;
    cloud.remove(draftId);
    await session.refresh();
    expect(COMPOSER.held()).toBeNull();
  });

  it("keeps a tombstoned draft that has unsaved edits", async () => {
    const session = await openSession();
    const draftId = await typeAndSave(session, COMPOSER, "saved");
    // The next save is refused, so the text is still only here.
    cloud.handlers.save = () => {
      throw draftRpcError("E_INVALID_ARGUMENT", "drafts.saveForHost");
    };
    COMPOSER.type(COMPUTER, "typed since");
    await session.flush([draftId]);
    cloud.remove(draftId);
    await session.refresh();

    expect(COMPOSER.held()).toMatchObject({
      draftId,
      text: "typed since",
      unsaved: true,
    });
  });

  it.each([COMPOSER, QUESTION, NEW_CHAT])(
    "shows the new draft for a place whose last one it calls deleted: $name",
    async (rig) => {
      const session = await openSession();
      const gone = await typeAndSave(session, rig, "sent elsewhere");
      cloud.remove(gone);
      cloud.put(rig.document("draft-next", 1, "typed elsewhere"));

      await session.refresh();

      expect(rig.held()).toMatchObject({
        draftId: "draft-next",
        text: "typed elsewhere",
      });
    },
  );

  it("comes back after 1 s and then less often until it is whole", async () => {
    cloud.handlers.list = () => {
      throw draftRpcError("RPC_ERROR", "drafts.listForHost");
    };
    await openSession();
    expect(cloud.listings).toHaveLength(1);

    for (const [index, wait] of [
      1_000, 2_000, 4_000, 8_000, 15_000,
    ].entries()) {
      // A failed listing and a partial one are repeated alike.
      if (index === 2)
        cloud.handlers.list = (request) => ({
          ...cloud.serve.list(request),
          complete: false,
        });
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(cloud.listings).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(cloud.listings).toHaveLength(index + 2);
    }

    cloud.handlers.list = cloud.serve.list;
    await vi.advanceTimersByTimeAsync(15_000);
    const whole = cloud.listings.length;
    // Only the listing every 30 s is left.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(cloud.listings.length - whole).toBeLessThanOrEqual(1);
  });

  it("repeats a partial listing also when that one is still sending saves by then", async () => {
    const session = await openSession();
    const draftId = COMPOSER.type(COMPUTER, "typed");
    const saving = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    cloud.handlers.save = async (request) => {
      saving.resolve();
      await answered.promise;
      return cloud.serve.save(request);
    };
    cloud.handlers.list = (request) => ({
      ...cloud.serve.list(request),
      complete: false,
    });
    const listed = cloud.listings.length;
    const partial = session.refresh();
    await saving.promise;
    cloud.handlers.list = cloud.serve.list;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cloud.listings).toHaveLength(listed + 1);

    answered.resolve();
    await partial;
    await settle();
    expect(cloud.listings).toHaveLength(listed + 2);
    expect(cloud.document(draftId)).not.toBeNull();
  });

  it("starts by itself on a person's computer whose first listing was refused", async () => {
    registerPersonalDraftComputers("user-1", [COMPUTER]);
    let listings = 0;
    const subscribed = vi.fn();
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: withDraftTestRequestMethods({
        request: () => {
          listings += 1;
          return listings === 1
            ? Promise.reject(new Error("offline"))
            : Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
              });
        },
      }) as never,
      streamClient: signallingDraftStreamClient(subscribed),
      timing: undefined,
    });
    await settle();
    expect(subscribed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(subscribed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listings).toBe(2);
  });

  it("adopts and saves what was typed while a computer of unknown owner could not be listed", async () => {
    registerDraftComputers(new Map([[COMPUTER, null]]));
    const storeId = checkedLandingHost(COMPUTER);
    let offline = true;
    const upserts: DraftWrite[] = [];
    const session = acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: withDraftTestRequestMethods({
        request: (method: string, params: { readonly draft: DraftWrite }) => {
          if (method === "drafts.upsert") {
            upserts.push(params.draft);
            return Promise.resolve({
              draft: cloudDocumentFor(COMPUTER, params.draft, 1),
            });
          }
          return offline
            ? Promise.reject(new Error("offline"))
            : Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
                storeId,
              });
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await settle();
    const draftId = LANDING.type(COMPUTER, "typed offline");

    await session.flush([draftId]);

    expect(upserts).toEqual([]);
    expect(useLandingDraftStore.getState().drafts[0]?.adoption.state).toBe(
      "unadopted",
    );

    offline = false;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(upserts.map((draft) => draft.draftId)).toEqual([draftId]);
    expect(useLandingDraftStore.getState().drafts[0]?.adoption.state).toBe(
      "adopted",
    );
    expect(LANDING.held()).toMatchObject({ unsaved: false });
  });

  it("deletes again a draft deleted here that it shows live", async () => {
    const session = await openSession();
    const draftId = await typeAndSave(session, LANDING, "deleted here");
    await session.deleteOnHostOutcome(draftId, null);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    // A save that was lost on the way lands after the delete.
    cloud.put(LANDING.document(draftId, 2, "landed late"));

    await session.refresh();
    await settle();

    expect(cloud.deletes.map((request) => request.draftId)).toEqual([
      draftId,
      draftId,
    ]);
    expect(LANDING.held()).toBeNull();
  });

  it.each(["sent", "deleted"] as const)(
    "brings up the other draft for a place once the one held there is %s",
    async (end) => {
      const session = await openSession();
      const held = await typeAndSave(session, COMPOSER, "held here");
      cloud.put(COMPOSER.document("draft-other", 1, "typed elsewhere"));
      await session.refresh();
      expect(COMPOSER.held()).toMatchObject({ draftId: held });

      if (end === "sent") {
        await submitComposerDraft(RIG_ADDRESS);
      } else {
        useComposerDraftStore.setState({ drafts: {} });
        await session.deleteOnHostOutcome(held, null);
      }
      await settle();
      await settle();

      expect(COMPOSER.held()).toMatchObject({
        draftId: "draft-other",
        text: "typed elsewhere",
      });
    },
  );

  it("makes exactly one more listing for all those asked while one runs", async () => {
    const session = await openSession();
    const listing = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await listing.promise;
      return cloud.serve.list(request);
    };
    const first = session.refresh();
    await settle();
    const asked = cloud.listings.length;
    const others = [session.refresh(), session.refresh(), session.refresh()];
    listing.resolve();
    await Promise.all([first, ...others]);
    await settle();

    expect(cloud.listings).toHaveLength(asked + 1);
  });
});

describe("a cloud session's saves", () => {
  it("keeps the text of a draft saved elsewhere and saves it on that revision", async () => {
    const session = await openSession();
    const draftId = await typeAndSave(session, COMPOSER, "one");
    cloud.put(COMPOSER.document(draftId, 7, "from another device"));

    COMPOSER.type(COMPUTER, "mine");
    await session.flush([draftId]);
    expect(COMPOSER.held()).toMatchObject({
      text: "from another device mine",
      hostRevision: 7,
      unsaved: true,
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(savesOf(draftId).map(({ draft }) => draft.revision)).toEqual([
      0, 1, 7,
    ]);
    expect(COMPOSER.held()).toMatchObject({
      text: "from another device mine",
      hostRevision: 8,
      unsaved: false,
    });
  });

  it.each(RIGS)(
    "counts a save that waited from the revision the one before it got: $name",
    async (rig) => {
      const session = await openSession();
      const asked = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      cloud.handlers.save = async (request) => {
        asked.resolve();
        await answered.promise;
        return cloud.serve.save(request);
      };
      const draftId = rig.type(COMPUTER, "one");
      const first = session.flush([draftId]);
      await asked.promise;
      rig.type(COMPUTER, "one and two");
      const second = session.flush([draftId]);
      await settle();
      expect(cloud.saves).toHaveLength(1);

      answered.resolve();
      await Promise.all([first, second]);

      expect(savesOf(draftId).map(({ draft }) => draft.revision)).toEqual([
        0, 1,
      ]);
      expect(rig.held()).toMatchObject({
        text: "one and two",
        hostRevision: 2,
        unsaved: false,
      });
    },
  );

  it("deletes the answers a person cleared, and the next one starts a new draft", async () => {
    const session = await openSession();
    const cleared = await typeAndSave(session, QUESTION, "half an answer");

    discardInterviewDraft(RIG_ADDRESS, RIG_BLOCK_ID);
    await settle();
    await session.refresh();

    expect(QUESTION.held()).toBeNull();
    expect(cloud.document(cleared)).toBeNull();
    const next = await typeAndSave(session, QUESTION, "another answer");
    expect(next).not.toBe(cleared);
    expect(cloud.document(next)?.revision).toBe(1);
  });

  it.each(RIGS)(
    "goes on under a new id when the old one is spent: $name",
    async (rig) => {
      const session = await openSession();
      const spent = await typeAndSave(session, rig, "one");
      cloud.remove(spent);

      rig.type(COMPUTER, "two");
      await session.flush([spent]);
      // The copy is saved on its own debounce.
      await vi.advanceTimersByTimeAsync(0);
      await session.flush([rig.held()?.draftId ?? spent]);

      const copy = rig.held();
      expect(copy).toMatchObject({ text: "two", unsaved: false });
      expect(copy?.draftId).not.toBe(spent);
      expect(
        savesOf(copy?.draftId ?? "").map(({ supersedesRevision, draft }) => ({
          supersedesRevision,
          supersedes: draft.supersedes,
          revision: draft.revision,
        })),
      ).toEqual([
        rig === COMPOSER
          ? { supersedesRevision: null, supersedes: null, revision: 0 }
          : { supersedesRevision: 1, supersedes: spent, revision: 0 },
      ]);
    },
  );

  it("uploads the images again when the cloud no longer holds them", async () => {
    const session = await openSession();
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await startImageWrite().put(bytes);
    let refusals = 1;
    cloud.handlers.save = (request) => {
      if (refusals === 0) return cloud.serve.save(request);
      refusals -= 1;
      throw draftRpcError("NOT_FOUND", "drafts.saveForHost");
    };
    bindComposerDraftHost(RIG_ADDRESS, COMPUTER);
    useComposerDraftStore.getState().setSnapshot(
      RIG_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "image-1",
                  hash,
                  fileName: "image.png",
                  mimeType: "image/png",
                  size: bytes.byteLength,
                },
              },
            ],
          },
        ],
      },
      null,
    );
    const draftId = COMPOSER.held()?.draftId ?? "";
    await session.flush([draftId]);
    expect(cloud.uploads).toEqual([hash]);

    await vi.advanceTimersByTimeAsync(1_000);
    await session.drainWrites([draftId]);

    expect(cloud.uploads).toEqual([hash, hash]);
    expect(COMPOSER.held()).toMatchObject({ unsaved: false });
  });

  it("sends a refused content again only once the text changes", async () => {
    const session = await openSession();
    cloud.handlers.save = () => {
      throw draftRpcError("E_INVALID_ARGUMENT", "drafts.saveForHost");
    };
    const draftId = await typeAndSave(session, COMPOSER, "too much");
    cloud.handlers.save = cloud.serve.save;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savesOf(draftId)).toHaveLength(1);

    COMPOSER.type(COMPUTER, "less");
    await session.flush([draftId]);
    expect(savesOf(draftId)).toHaveLength(2);
    expect(COMPOSER.held()).toMatchObject({ text: "less", unsaved: false });
  });
});

/** New task drafts sync like any other. Their marker stays on this device. */
describe("a New task draft in a cloud session", () => {
  const marker = (accountId: string): LandingDraftIntro => ({
    kind: "task",
    badgeColor: null,
    openedAt: 1,
    accountId,
    hostId: COMPUTER,
  });

  beforeEach(() => {
    installDraftStorageLock();
    useAuthStore.setState({
      profile: { userId: "user-1", userName: "user-1", email: "" },
    });
  });

  function startMarked(accountId: string, text: string): string {
    bindLandingAdoptionHost(COMPUTER);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftIntro(draftId, marker(accountId));
    type(draftId, text);
    return draftId;
  }

  function type(draftId: string, text: string): void {
    useLandingDraftStore.getState().setDraftContent(draftId, typed(text), null);
  }

  function row(draftId: string) {
    return useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
  }

  it("is saved without its marker, unlike a draft with a host picked by name", async () => {
    const session = await openSession();
    bindLandingAdoptionHost(COMPUTER);
    const named = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === named ? { ...draft, namedHostId: COMPUTER } : draft,
      ),
    }));
    type(named, "stays here");

    const marked = startMarked("user-1", "a new task");
    await session.flush([named, marked]);

    expect(cloud.saves.map((save) => save.draft.draftId)).toEqual([marked]);
    expect(cloud.saves[0].draft).not.toHaveProperty("intro");
    expect(row(marked)?.intro).toEqual(marker("user-1"));
  });

  it("keeps its marker under the new id when the old one is spent", async () => {
    const session = await openSession();
    const spent = startMarked("user-1", "one");
    await session.flush([spent]);
    cloud.remove(spent);

    type(spent, "two");
    await session.flush([spent]);
    await vi.advanceTimersByTimeAsync(0);

    const copy = cloud.saves.at(-1)?.draft.draftId ?? spent;
    expect(copy).not.toBe(spent);
    expect(row(copy)?.intro).toEqual(marker("user-1"));
  });

  it("is never uploaded when another account marked it", async () => {
    // Numbered by the computer, before its drafts moved to the cloud.
    const numbered = "numbered-by-the-computer";
    const document = LANDING.document(numbered, 40, "theirs, synced");
    if (document.kind !== "landing") throw new Error("not a Start page one");
    expect(applyLandingHostDocuments([document])).toEqual([{ taken: true }]);
    useLandingDraftStore.getState().setDraftIntro(numbered, marker("user-2"));

    const session = await openSession();
    const fresh = startMarked("user-2", "theirs, new");
    const own = startMarked("user-1", "mine");
    await session.flush([own]);
    useLandingDraftStore.getState().setDraftIntro(own, marker("user-2"));
    type(own, "mine no longer");
    await session.flush([own, fresh, numbered]);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(cloud.saves.map((save) => save.draft.draftId)).toEqual([own]);
    expect(row(fresh)?.adoption.state).toBe("unadopted");
  });

  it("keeps its marker through the rows a listing brings", async () => {
    const session = await openSession();
    const draftId = startMarked("user-1", "mine");
    await session.flush([draftId]);

    cloud.put(LANDING.document(draftId, 2, "typed elsewhere"));
    void session.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(JSON.stringify(row(draftId)?.content)).toContain("typed elsewhere");
    expect(row(draftId)?.intro).toEqual(marker("user-1"));

    cloud.put({
      ...LANDING.document("successor", 1, "moved on"),
      supersedes: draftId,
    });
    cloud.remove(draftId);
    void session.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row("successor")?.intro).toEqual(marker("user-1"));
  });
});

describe("the Start page's move to a copy made elsewhere", () => {
  beforeEach(async () => {
    installDraftStorageLock();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await settle();
  });

  afterEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetTabSyncCoordinatorForTesting();
  });

  it.each(["in a tab", "outside the strip"] as const)(
    "keeps a draft with unsaved typing, open %s",
    async (where) => {
      const session = await openSession();
      cloud.handlers.save = () => {
        throw draftRpcError("E_INVALID_ARGUMENT", "drafts.saveForHost");
      };
      bindLandingAdoptionHost(COMPUTER);
      const old = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(old, typed("unsaved typing"), null);
      if (where === "in a tab") {
        tabCommandCoordinator.activateTab({
          kind: "draft",
          draftId: old,
          settings: null,
          create: true,
        });
      }
      await session.flush([old]);
      const activated = vi.spyOn(tabCommandCoordinator, "activateTab");

      cloud.put({
        ...LANDING.document("copy", 1, "copied elsewhere"),
        supersedes: old,
      });
      cloud.remove(old);
      void session.refresh();
      await vi.advanceTimersByTimeAsync(1_000);

      const { drafts, activeDraftId } = useLandingDraftStore.getState();
      expect(drafts.map((draft) => draft.id).sort()).toEqual(
        [old, "copy"].sort(),
      );
      expect(activeDraftId).toBe(old);
      expect(activated).not.toHaveBeenCalled();
      expect(
        JSON.stringify(drafts.find((draft) => draft.id === old)?.content),
      ).toContain("unsaved typing");
    },
  );
});
