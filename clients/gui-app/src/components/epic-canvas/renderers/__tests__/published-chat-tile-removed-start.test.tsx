import {
  chatTileSessionViewCalls,
  cloudChatList,
  environments,
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseCloudChatTranscript,
  NODE,
  readyState,
  render,
  replicaNotFetched,
  runtimeClient,
} from "./published-chat-tile-test-support";
import { screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FIRST_COHORT } from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { PublishedChatTile } from "@/components/epic-canvas/renderers/published-chat-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { manifestOf } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

installPublishedChatTileHooks();

const EPIC_ID = "epic-1";
const REMOVED_AT = 1_700_000_000_000;
const LINE = "Started from a deleted message";

function signInAs(userId: string): void {
  environments.pool = true;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

function cloudRow(anchorRemovedAt: number | undefined): CloudChatSummaryV14 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId: NODE.chatId,
      ownerUserId: NODE.ownerUserId,
    },
    ownerHostId: NODE.ownerHostId,
    createdAt: 1,
    visibility: "task",
    title: "Some thread",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    anchorRemovedAt,
  };
}

function negotiateCloudList(minor: number): void {
  recordNegotiatedHostManifest(
    "host-1",
    manifestOf(["epic.listCollaborators", "epic.listCloudChats"], {
      "epic.listCloudChats": { major: 1, minor },
    }),
  );
}

function warmTask(chats: Parameters<typeof warmEpic>[1]): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, "host-1");
  return handle;
}

/** The references as a list answer for the signed-in viewer leaves them. */
function answerRefs(
  handle: OpenEpicStoreHandle,
  anchorRemovedAt: number | undefined,
): void {
  const viewer = useAuthStore.getState().profile?.userId ?? null;
  if (viewer === null) throw new Error("nobody is signed in");
  act(() => {
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId: NODE.chatId,
          ownerUserId: NODE.ownerUserId,
          originHostId: NODE.ownerHostId,
          title: "Some thread",
          publicId: null,
          pendingMove: false,
          anchorRemovedAt,
        },
      ],
      null,
      true,
      viewer,
    );
  });
}

async function renderTile(handle: OpenEpicStoreHandle): Promise<void> {
  mockUseCloudChatTranscript.mockReturnValue(await readyState([FIRST_COHORT]));
  mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
  render(
    <EpicSessionContext value={handle}>
      <EpicSessionHostClientContext
        value={runtimeClient().createRequesterForHostId("host-1")}
      >
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId={EPIC_ID}
        />
      </EpicSessionHostClientContext>
    </EpicSessionContext>,
  );
  await waitFor(() => {
    expect(chatTileSessionViewCalls.length).toBeGreaterThan(0);
  });
}

afterEach(() => {
  coolAllEpics();
});

/** A thread of the viewer's own held by the task under the tile's chat id. */
function ownThread(overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(NODE.chatId, {
    title: "Viewer's own thread",
    userId: NODE.ownerUserId,
    hostId: NODE.ownerHostId,
    chatKind: "thread",
    threadOf: "bot-1",
    ...overrides,
  });
}

describe("a published copy of a thread whose start was deleted", () => {
  it("says so when the owner-scoped references state it", async () => {
    signInAs("viewer-user");
    const handle = warmTask([]);
    answerRefs(handle, REMOVED_AT);

    await renderTile(handle);

    expect(screen.getByText(LINE)).toBeTruthy();
  });

  it("says nothing when neither source states it", async () => {
    signInAs("viewer-user");
    negotiateCloudList(4);
    cloudChatList.rows = [cloudRow(undefined)];
    const handle = warmTask([]);
    answerRefs(handle, undefined);

    await renderTile(handle);

    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("says so for the viewer's own cloud-only copy, which the task holds no row for", async () => {
    signInAs(NODE.ownerUserId);
    negotiateCloudList(4);
    cloudChatList.rows = [cloudRow(REMOVED_AT)];
    const handle = warmTask([]);

    await renderTile(handle);

    await waitFor(() => {
      expect(screen.getByText(LINE)).toBeTruthy();
    });
  });

  it("ignores a cloud list that does not state it, negotiated at 1.3", async () => {
    signInAs("viewer-user");
    negotiateCloudList(3);
    cloudChatList.rows = [cloudRow(undefined)];
    const handle = warmTask([]);

    await renderTile(handle);

    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("leaves a copy the task holds as the viewer's own thread to its conversation, which draws its own start", async () => {
    signInAs(NODE.ownerUserId);
    negotiateCloudList(4);
    cloudChatList.rows = [cloudRow(REMOVED_AT)];
    const handle = warmTask([ownThread({ anchorRemovedAt: REMOVED_AT })]);
    answerRefs(handle, REMOVED_AT);

    await renderTile(handle);

    expect(screen.queryByText(LINE)).toBeNull();
  });

  it.each([
    { teammateStamped: true, viewerStamped: false },
    { teammateStamped: true, viewerStamped: true },
    { teammateStamped: false, viewerStamped: true },
    { teammateStamped: false, viewerStamped: false },
  ])(
    "says it for a teammate's copy by the teammate's own fact when the viewer's thread has the same id (teammate stamped: $teammateStamped, viewer's: $viewerStamped)",
    async ({ teammateStamped, viewerStamped }) => {
      signInAs("viewer-user");
      const handle = warmTask([
        ownThread({
          userId: "viewer-user",
          hostId: "host-1",
          anchorRemovedAt: viewerStamped ? REMOVED_AT : undefined,
        }),
      ]);
      answerRefs(handle, teammateStamped ? REMOVED_AT : undefined);

      await renderTile(handle);

      expect(screen.queryByText(LINE) !== null).toBe(teammateStamped);
    },
  );

  describe("with both sources populated", () => {
    async function mountBoth(): Promise<OpenEpicStoreHandle> {
      signInAs("viewer-user");
      negotiateCloudList(4);
      cloudChatList.rows = [cloudRow(REMOVED_AT)];
      const handle = warmTask([]);
      answerRefs(handle, REMOVED_AT);
      await renderTile(handle);
      expect(screen.getByText(LINE)).toBeTruthy();
      // From here the host no longer lists the chat to this viewer.
      cloudChatList.rows = [];
      return handle;
    }

    it("clears when the viewer loses sight of the chat", async () => {
      const handle = await mountBoth();

      act(() => {
        const viewer = useAuthStore.getState().profile?.userId ?? "";
        handle.store.getState().applyChatRecordRefs([], null, true, viewer);
      });

      await waitFor(() => {
        expect(screen.queryByText(LINE)).toBeNull();
      });
    });

    it("clears when the viewer loses sight of the chat, though the cloud list still states it", async () => {
      const handle = await mountBoth();
      cloudChatList.rows = [cloudRow(REMOVED_AT)];

      act(() => {
        const viewer = useAuthStore.getState().profile?.userId ?? "";
        handle.store.getState().applyChatRecordRefs([], null, true, viewer);
      });

      await waitFor(() => {
        expect(screen.queryByText(LINE)).toBeNull();
      });
    });

    it("clears when the account switches", async () => {
      await mountBoth();

      act(() => {
        signInAs("another-viewer");
      });

      await waitFor(() => {
        expect(screen.queryByText(LINE)).toBeNull();
      });
    });
  });
});
