/**
 * What the four draft stores do with a draft's numbering: which documents they
 * take for a place that already holds one, and what a reload keeps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  draftKindRigs,
  RIG_ADDRESS,
  RIG_BLOCK_ID,
  type DraftKindRig,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  renumberComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  applyInterviewHostDocument,
  copyInterviewDraft,
  rehydrateInterviewDraftsFromStorage,
  renumberInterviewDraft,
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  applyNewChatHostDocument,
  copyNewChatDraft,
  renumberNewChatDraft,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  renumberLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const COMPUTER = "host-numbering";
const [LANDING, COMPOSER, QUESTION, NEW_CHAT] = draftKindRigs(COMPUTER);

function emptyStores(): void {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
}

beforeEach(() => {
  installDraftStorageLock();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-1", userName: "user-1", email: "" },
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  emptyStores();
  useNewConversationModalStore.getState().resetForTests();
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
});

describe.each([
  { rig: QUESTION, apply: applyInterviewHostDocument },
  { rig: NEW_CHAT, apply: applyNewChatHostDocument },
])("another device's row for a place: $rig.name", ({ rig, apply }) => {
  it("takes another draft only when it replaces the held one, and no older revision", () => {
    expect(apply(rig.document("first", 5, "five"))).toBe(true);

    expect(apply(rig.document("unrelated", 9, "not this one"))).toBe(false);
    expect(apply(rig.document("first", 3, "three"))).toBe(false);
    expect(rig.held()).toMatchObject({
      draftId: "first",
      hostRevision: 5,
      text: "five",
    });

    expect(
      apply({ ...rig.document("copy", 1, "moved on"), supersedes: "first" }),
    ).toBe(true);
    expect(rig.held()).toMatchObject({ draftId: "copy", text: "moved on" });
  });
});

interface CopiedRow {
  readonly numberedBy?: "cloud" | undefined;
  readonly supersedesRevision?: number | undefined;
}

const RENUMBERING = {
  numberedBy: "cloud",
  hostRevision: 3,
  unsaved: false,
} as const;

/**
 * For each store: a draft numbered by the cloud is copied, and the copy, once
 * saved, is numbered by the cloud too.
 */
const COPIES: ReadonlyArray<{
  readonly rig: DraftKindRig;
  readonly copy: (draftId: string) => void;
  readonly row: () => CopiedRow | null | undefined;
}> = [
  {
    rig: LANDING,
    copy: (draftId) => {
      renumberLandingDraft(draftId, RENUMBERING);
      useLandingDraftStore.getState().forkDraft(draftId, "landing-copy");
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.filter((draft) => draft.id === "landing-copy"),
      }));
      renumberLandingDraft("landing-copy", RENUMBERING);
    },
    row: () => useLandingDraftStore.getState().drafts[0],
  },
  {
    rig: COMPOSER,
    copy: (draftId) => {
      renumberComposerDraft(draftId, RENUMBERING);
      useComposerDraftStore.getState().detachDraftIdentity(RIG_ADDRESS);
      renumberComposerDraft(COMPOSER.held()?.draftId ?? "", RENUMBERING);
    },
    row: () => Object.values(useComposerDraftStore.getState().drafts)[0],
  },
  {
    rig: QUESTION,
    copy: (draftId) => {
      renumberInterviewDraft(draftId, RENUMBERING);
      renumberInterviewDraft(copyInterviewDraft(draftId) ?? "", RENUMBERING);
    },
    row: () =>
      selectInterviewDraft(
        useInterviewDraftStore.getState().draftsByAddress,
        RIG_ADDRESS,
        RIG_BLOCK_ID,
      ),
  },
  {
    rig: NEW_CHAT,
    copy: (draftId) => {
      renumberNewChatDraft(draftId, RENUMBERING);
      renumberNewChatDraft(copyNewChatDraft(draftId) ?? "", RENUMBERING);
    },
    row: () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        RIG_ADDRESS.epicId
      ],
  },
];

it.each(COPIES)(
  "keeps who numbered a copy, and the revision it replaces, over a reload: $rig.name",
  async ({ rig, copy, row }) => {
    copy(rig.type(COMPUTER, "typed"));
    const kept = { numberedBy: "cloud", supersedesRevision: 3 };
    expect(row()).toMatchObject(kept);
    await withAccountStorageLock(() => undefined);

    // Emptying a store writes over what it saved, so put that back.
    const saved = Object.keys(window.localStorage).map(
      (key) => [key, window.localStorage.getItem(key) ?? ""] as const,
    );
    emptyStores();
    await withAccountStorageLock(() => undefined);
    window.localStorage.clear();
    for (const [key, value] of saved) window.localStorage.setItem(key, value);
    await useLandingDraftStore.persist.rehydrate();
    await useComposerDraftStore.persist.rehydrate();
    rehydrateInterviewDraftsFromStorage();
    await useNewConversationModalStore.persist.rehydrate();

    await vi.waitFor(() => expect(row()).toMatchObject(kept));
  },
);
