/**
 * A Start page's draft that a host deletes, stops listing or supersedes while
 * its first message waits, through the real mirror session and stores.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  landingDocument,
  listDraftsOnHost,
  OWNER_HOST_ID,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  acquireDraftMirrorSession,
  cloudDraftIngestSeq,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  sweepAbsentCloudDraftMirrors,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  loseStartPageAnswer,
  sendStartPage,
  stageTakesStartPage,
  startPageCreateGoesOut,
} from "@/lib/sandboxes/__tests__/start-page-send.fixture";
import { followStartPageOpenings } from "@/lib/sandboxes/start-page-opening";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  holdStartPageText,
  readStartPageOpening,
} from "@/stores/sandboxes/opening-send-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

const ACCOUNT = "host-loss-account";
const DRAFT_ID = "host-loss-draft";
const COPY_ID = "host-loss-copy";
const SURFACE = "host-loss-surface";
const TASK = {
  epicId: "host-loss-task",
  chatId: "host-loss-chat",
  hostId: "host-loss-sandbox",
  userId: ACCOUNT,
};
const MESSAGE = typed("fix the login bug");
const TYPED = typed("and then the tests");
const BOTH: JsonContent = {
  type: "doc",
  content: [...(MESSAGE.content ?? []), ...(TYPED.content ?? [])],
};

function draftContent(id: string): JsonContent | undefined {
  return useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
    ?.content;
}

function draftTabs(): ReadonlyArray<string> {
  return useTabsStore
    .getState()
    .stripOrder.filter((ref) => ref.kind === "draft")
    .map(({ id }) => id);
}

/** The host lists the draft, synced, and the person has it open in its tab. */
async function openSyncedDraft(): Promise<
  (frame: DraftDocument | null) => void
> {
  const subscribed = Promise.withResolvers<void>();
  const listed = Promise.withResolvers<void>();
  onTestFinished(
    useLandingDraftStore.subscribe(() => {
      if (draftContent(DRAFT_ID) !== undefined) listed.resolve();
    }),
  );
  const stream = drivenDraftStreamClient(() => subscribed.resolve());
  const row: DraftDocument = landingDocument(DRAFT_ID, 1, "fix the login bug");
  acquireDraftMirrorSession({
    hostId: OWNER_HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string) =>
        method === "drafts.list"
          ? Promise.resolve({
              drafts: [row],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            })
          : Promise.reject(new Error(`unexpected ${method}`)),
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
  await listed.promise;
  expect(draftContent(DRAFT_ID)).toEqual(MESSAGE);
  useLandingDraftStore.getState().openDraft(DRAFT_ID);
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: DRAFT_ID,
    settings: null,
    create: true,
  });
  // `null` is the host's delete of the draft; a document is its upsert.
  return (document) => {
    stream.emitFrame(
      document === null
        ? {
            kind: "delete",
            hasBinaryPayload: false,
            storeSeq: 1,
            draftId: DRAFT_ID,
            revision: 2,
          }
        : {
            kind: "upsert",
            hasBinaryPayload: false,
            storeSeq: 1,
            draftId: document.draftId,
            revision: document.revision,
            draft: document,
          },
    );
  };
}

/** Send was pressed on the draft, and more was typed on its chat. */
function sendAndTypeOn(): void {
  onTestFinished(followStartPageOpenings());
  stageTakesStartPage(DRAFT_ID, SURFACE, "creating");
  sendStartPage(DRAFT_ID, MESSAGE);
  holdStartPageText(DRAFT_ID, { typed: TYPED });
}

function expectStartGoesOn(): void {
  expect(draftTabs()).toEqual([DRAFT_ID]);
  expect(draftContent(DRAFT_ID)).toEqual(MESSAGE);
  expect(readStartPageOpening(DRAFT_ID)).toMatchObject({
    phase: { kind: "starting" },
    typed: TYPED,
  });
}

function cancelBringsBothBack(): void {
  useStagedSandboxStore.getState().cancel(SURFACE);
  expect(draftContent(DRAFT_ID)).toEqual(BOTH);
}

function reset(): void {
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  draftRuntimeRegistry.resetForTesting();
  clearOpeningSends();
  useStagedSandboxStore.setState({ bySurface: {} });
  useInitialChatHandoffStore.getState().resetForTests();
  __resetTabSyncCoordinatorForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.clear();
}

beforeEach(async () => {
  reset();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: ACCOUNT, userName: ACCOUNT, email: "" },
    contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
  });
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
});

afterEach(() => {
  vi.useRealTimers();
  reset();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("a Start page's draft while its first message waits for a sandbox", () => {
  it("stays, with the typed text, when its host deletes it", async () => {
    const emit = await openSyncedDraft();
    sendAndTypeOn();
    vi.useFakeTimers();

    emit(null);
    await vi.advanceTimersByTimeAsync(50);

    expectStartGoesOn();
    cancelBringsBothBack();
  });

  it("stays, with the typed text, when its host no longer lists it", async () => {
    await openSyncedDraft();
    sendAndTypeOn();

    releaseDraftMirrorSession(OWNER_HOST_ID);
    await listDraftsOnHost([], [], OWNER_HOST_ID);

    expectStartGoesOn();
    cancelBringsBothBack();
  });

  it("stays, with the typed text, when another host's sweep finds it gone", async () => {
    await openSyncedDraft();
    sendAndTypeOn();
    // A host with a session here reports its own deletions, so the sweep
    // leaves its drafts alone.
    releaseDraftMirrorSession(OWNER_HOST_ID);

    sweepAbsentCloudDraftMirrors(
      "host-loss-other",
      new Map(),
      cloudDraftIngestSeq(),
    );

    expectStartGoesOn();
    cancelBringsBothBack();
  });

  it.each(["edited elsewhere", "fix the login bug"])(
    "keeps its tab when a newer copy reading '%s' arrives after the create's answer is lost, and takes the typed text once no task came of it",
    async (copy) => {
      const emit = await openSyncedDraft();
      sendAndTypeOn();
      const { attempt } = startPageCreateGoesOut(DRAFT_ID, SURFACE, TASK);
      loseStartPageAnswer(DRAFT_ID, TASK, MESSAGE);
      draftRuntimeRegistry.complete(attempt);
      expect(readStartPageOpening(DRAFT_ID)?.phase.kind).toBe("unanswered");
      vi.useFakeTimers();

      emit({
        ...landingDocument(COPY_ID, 2, copy),
        supersedes: DRAFT_ID,
      });
      await vi.advanceTimersByTimeAsync(20);

      expect(draftTabs()).toEqual([DRAFT_ID]);
      expect(draftContent(COPY_ID)).toEqual(typed(copy));
      useInitialChatHandoffStore.getState().markFailed(TASK, "not created");
      expect(draftContent(DRAFT_ID)).toEqual(BOTH);
    },
  );
});
