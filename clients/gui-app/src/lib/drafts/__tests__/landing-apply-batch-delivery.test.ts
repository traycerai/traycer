import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  applyIncomingDraftDocument,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const HOST_ID = "host-held-batch";
const DRAFT_ID = "draft-held-batch";

const document: Extract<DraftDocument, { readonly kind: "landing" }> = {
  draftId: DRAFT_ID,
  kind: "landing",
  target: { epicId: null, chatId: null, blockId: null },
  revision: 3,
  lastTouchedAt: 1,
  workspace: null,
  supersedes: null,
  ownerHostId: HOST_ID,
  origin: "own",
  adoption: { state: "adopted", hostId: HOST_ID },
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
  portable: {
    content: EMPTY_LANDING_DRAFT_CONTENT,
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

const EMPTY_VIEW: LandingSendsView = {
  coverage: "complete",
  stamps: {},
  clearedStamps: {},
  retiredDraftIds: [],
  deliveryRevision: 0,
  deliveries: [],
};

/** Main's landing sends, with a pre-upgrade delivery that has no delete route. */
function installMain(): {
  readonly deliver: () => void;
  readonly resolvedTargets: () => readonly LandingSendsRequest[];
} {
  let delivered = false;
  let view = EMPTY_VIEW;
  let listener: ((next: LandingSendsView) => void) | null = null;
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    switch (request.kind) {
      case "retirement-view":
        return {
          kind: "retirement-view",
          snapshot: { revision: 1, retiredIds: delivered ? [DRAFT_ID] : [] },
        };
      case "check-draft":
        return { kind: "draft-checked", delivered };
      case "list":
        return { kind: "listed", view };
      case "resolve-delete-target":
        return { kind: "delete-target-resolved", view };
      default:
        return { kind: "unavailable", reason: "fixture" };
    }
  });
  installDesktopLandingSends({
    call,
    onChange: (next) => {
      listener = next;
      return { dispose: () => undefined };
    },
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  return {
    deliver: () => {
      delivered = true;
      view = {
        ...EMPTY_VIEW,
        deliveryRevision: 1,
        deliveries: [
          { draftId: DRAFT_ID, revision: 3, deleteTarget: null, final: false },
        ],
      };
      listener?.(view);
    },
    resolvedTargets: () =>
      call.mock.calls
        .map(([request]) => request)
        .filter((request) => request.kind === "resolve-delete-target"),
  };
}

function signInAs(userId: string): void {
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
}

beforeEach(() => {
  installFreshIndexedDb();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  signInAs("account-a");
});

afterEach(() => {
  useAuthStore.setState({ contextMetadata: null });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
});

it.each([
  { switchedTo: null, expected: [{ accountId: "account-a" }] },
  { switchedTo: "account-b", expected: [] },
])(
  "binds a delivery heard during a held batch to the apply's account only (switched to $switchedTo)",
  async ({ switchedTo, expected }) => {
    const main = installMain();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let settled = false;
    const applied = applyIncomingDraftDocument(document).then(() => {
      settled = true;
    });
    // Past its reads, the document waits for the batch's timer.
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    main.deliver();
    if (switchedTo !== null) signInAs(switchedTo);
    await vi.advanceTimersByTimeAsync(16);
    await applied;

    expect(main.resolvedTargets()).toEqual(
      expected.map(({ accountId }) => ({
        kind: "resolve-delete-target",
        draftId: DRAFT_ID,
        hostId: HOST_ID,
        accountId,
      })),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === DRAFT_ID),
    ).toBe(false);
  },
);
