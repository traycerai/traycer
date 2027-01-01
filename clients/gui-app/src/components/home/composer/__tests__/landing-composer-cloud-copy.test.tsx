/**
 * The Start page's box while the cloud lists its draft before the draft's
 * computer is connected: what an edit and a Send do with the cloud's copy.
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type { DraftComposerPortable } from "@traycer/protocol/persistence/draft/schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  applyIncomingDraftDocument,
  beginCloudDraftHeadRead,
  bindLandingAdoptionHost,
  captureDraftMirrorApplyLifetime,
  ingestCloudDraftSummary,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import {
  applyLandingDraftDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  EMPTY_TERMINAL,
  TYPED,
  WORK_PROFILE,
  authorComposerContent,
  clickComposerSend,
  mountComposerWithDraftSurface,
  payloadAt,
  prepareComposerContent,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";

// The early start of the chat needs a computer; the box is what is tested here.
vi.mock("@/components/home/hooks/use-landing-new-chat-prestart", () => ({
  useLandingNewChatPrestart: () => ({
    connection: null,
    noteEdit: () => undefined,
  }),
}));

const { createEpic } = sharedComposerMocks();
const DRAFT_ID = "cloud-copied-draft";
const COMPUTER = "host-test";

function text(value: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  } satisfies JsonContent;
}

function landingDocument(
  content: JsonContent,
  permissionMode: "supervised" | "full_access",
): Extract<DraftDocument, { kind: "landing" }> {
  const runSettings: DraftComposerPortable["runSettings"] = {
    ...EMPTY_TERMINAL,
    profileId: WORK_PROFILE,
    permissionMode,
  };
  return {
    draftId: DRAFT_ID,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision: 0,
    lastTouchedAt: 2,
    workspace: null,
    supersedes: null,
    ownerHostId: COMPUTER,
    origin: "replica",
    adoption: { state: "adopted", hostId: COMPUTER },
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: 1,
      halted: null,
    },
    portable: {
      content,
      selection: null,
      runSettings,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

async function cloudLists(
  document: Extract<DraftDocument, { kind: "landing" }>,
): Promise<void> {
  const summary = {
    identity: {
      taskId: "scp_TESTDRAFTSSCOPEID000001",
      chatId: DRAFT_ID,
      ownerUserId: currentDraftBlobOwnerId() ?? "",
    },
    ownerHostId: COMPUTER,
    createdAt: 1,
    visibility: "private" as const,
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: "ab".repeat(32),
    publishedAt: 1,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
  await act(async () => {
    beginCloudDraftHeadRead(summary);
    await ingestCloudDraftSummary({
      hostId: POOL_HOST_ID,
      summary,
      document,
      readIsCurrent: captureDraftMirrorApplyLifetime(),
    });
  });
}

async function ownDraft(): Promise<void> {
  await applyIncomingDraftDocument({
    ...landingDocument(text("restored"), "supervised"),
    revision: 1,
    origin: "own",
  });
}

/** As a desktop window reopens a draft: its owner is saved and its origin is not. */
function restoredWithoutOrigin(): Promise<void> {
  applyLandingDraftDesktopProjection({
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    activeLandingDraftId: DRAFT_ID,
    landingDrafts: [
      {
        id: DRAFT_ID,
        mirrorHostId: COMPUTER,
        lastTouchedAt: 1,
        content: text("restored"),
        selection: null,
        settings: null,
        workspace: null,
        closed: false,
      },
    ],
  });
  expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
    origin: null,
    ownerHostId: COMPUTER,
  });
  return Promise.resolve();
}

function openBox(): void {
  bindLandingAdoptionHost(COMPUTER);
  useLandingDraftStore.setState({ activeDraftId: DRAFT_ID });
  mountComposerWithDraftSurface(DRAFT_ID, null, null);
}

describe("the Start page's box over the cloud's copy of its draft", () => {
  beforeEach(resetDraftMirrorCoordinatorForTests);
  afterEach(resetDraftMirrorCoordinatorForTests);

  it.each([
    {
      draft: "its own draft, the same text",
      open: ownDraft,
      cloud: "restored",
      copies: false,
    },
    {
      draft: "its own draft, other text",
      open: ownDraft,
      cloud: "restored and changed",
      copies: true,
    },
    {
      draft: "a restored draft of unknown origin, the same text",
      open: restoredWithoutOrigin,
      cloud: "restored",
      copies: true,
    },
  ])(
    "puts the first edit in the right draft: $draft",
    async ({ open, cloud, copies }) => {
      await open();
      openBox();
      await cloudLists(landingDocument(text(cloud), "supervised"));

      authorComposerContent();

      const { drafts, activeDraftId } = useLandingDraftStore.getState();
      if (activeDraftId === null) throw new Error("no draft is open");
      act(() => draftRuntimeRegistry.flush(activeDraftId));
      expect(drafts).toHaveLength(1);
      expect(activeDraftId === DRAFT_ID).toBe(!copies);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === activeDraftId),
      ).toMatchObject({ closed: false, content: TYPED });
      if (cloud !== "restored and changed") return;
      // Its computer answers: it is back with its own text, and stays closed.
      await act(ownDraft);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === DRAFT_ID),
      ).toMatchObject({
        origin: "own",
        content: text("restored"),
        closedOnThisDevice: true,
      });
    },
  );

  it("sends with the permission mode that was chosen elsewhere", async () => {
    await ownDraft();
    openBox();
    await cloudLists(landingDocument(text("restored"), "full_access"));

    await prepareComposerContent();
    await clickComposerSend();

    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(
      payloadAt(createEpic.mock.calls[0]?.[0], [
        "chat",
        "initialMessage",
        "settings",
        "permissionMode",
      ]),
    ).toBe("full_access");
  });
});
