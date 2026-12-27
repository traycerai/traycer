import {
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseCloudChatTranscript,
  mockUseHostReachability,
  mountPublishedChatCanvas,
  refusedUnpublished,
  replicaOk,
  runSandboxVerb,
  sandboxSurface,
  transcriptQueryTestState,
} from "./published-chat-tile-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { createReconnectOwner } from "@/hooks/chats/reconnect-send-owner";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import * as wake from "@/lib/sandboxes/sandbox-wake";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

installPublishedChatTileHooks(undefined);

describe("PublishedChatTile over a sleeping sandbox", () => {
  const canvas = mountPublishedChatCanvas();

  afterEach(() => {
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
    useComposerDraftStore.setState({ drafts: {} });
    useWorktreeIntentStagingStore.getState().resetForTests();
  });

  it.each(["cloud", "replica"])(
    "keeps Enter behind another tab's waiting batch on the %s copy",
    async (source) => {
      const previous = useSettingsStore.getState().defaultSelection;
      onTestFinished(() => {
        useSettingsStore.setState({ defaultSelection: previous });
      });
      useSettingsStore.setState({
        defaultSelection: {
          harnessId: "claude",
          modelSlug: "claude-sonnet",
          profileId: null,
        },
      });
      canvas.createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      const node = canvas.publishedCanvasChat(POOL_HOST_ID);
      const address = { epicId: node.taskId, chatId: node.chatId };
      const sibling = createReconnectOwner();
      onTestFinished(sibling.release);
      expect(sibling.claim({ ...address, userId: node.ownerUserId })).toBe(
        true,
      );
      await expect(sibling.ready()).resolves.toBe(true);
      const wakeSandbox = vi
        .spyOn(wake, "startSandboxWake")
        .mockResolvedValue(null);
      onTestFinished(() => {
        wakeSandbox.mockRestore();
      });
      mockUseHostReachability.mockReturnValue({
        status: "unreachable",
        hostLabel: "Sandbox",
      });
      sandboxSurface.state = {
        kind: "resting",
        sandbox: sandboxSummaryFixture({
          hostId: node.ownerHostId,
          state: "suspended",
        }),
        configuration: { kind: "personal" },
      };
      if (source === "replica") {
        transcriptQueryTestState.useRealCloudTranscript = false;
        mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
        const replica = replicaOk().data?.outcome;
        if (replica?.status !== "ok") throw new Error("expected a replica");
        mockUseChatReplicaRead.mockReturnValue({
          isPending: false,
          data: {
            outcome: {
              ...replica,
              chat: {
                ...replica.chat,
                userId: node.ownerUserId,
                hostId: node.ownerHostId,
              },
            },
          },
        });
      }
      const text = "send after the other message";
      useComposerDraftStore.getState().setSnapshot(
        address,
        {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        null,
      );
      canvas.openCanvasChat(node);
      canvas.renderCanvas();
      await advanceLegendListTime(0);
      const editor = await screen.findByTestId("composer-editor");
      await waitFor(() => expect(editor.textContent).toContain(text));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
          "disabled",
          false,
        ),
      );
      const draft = readComposerDraftSnapshot(address).content;
      // A staged folder change asks for a wake directly, bypassing the pending send.
      if (source === "replica") {
        useWorktreeIntentStagingStore.getState().stageIntent(
          {
            surface: "owner",
            hostId: node.hostId,
            epicId: node.taskId,
            ownerKind: "chat",
            ownerId: node.chatId,
          },
          {
            entries: [
              {
                kind: "import",
                workspacePath: "/project",
                repoIdentifier: null,
                isPrimary: true,
                worktreePath: "/other",
              },
            ],
          },
        );
      }
      const enter = () =>
        fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      enter();
      const notice = "Your messages in another tab are still waiting to send.";
      expect(
        (await screen.findByText(notice)).closest("[data-chat-composer]"),
      ).not.toBeNull();
      expect(wakeSandbox).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(runSandboxVerb).not.toHaveBeenCalled();
      expect(editor.textContent).toContain(text);
      expect(readComposerDraftSnapshot(address).content).toEqual(draft);
      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      expect(runSandboxVerb).toHaveBeenCalledWith("resume");
      expect(screen.getByText(notice)).toBeTruthy();
      act(sibling.release);
      expect(screen.queryByText(notice)).toBeNull();
      enter();
      if (source === "replica") {
        await waitFor(() =>
          expect(wakeSandbox.mock.calls.map((call) => call.slice(2))).toEqual([
            [node.ownerHostId, "send"],
          ]),
        );
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      } else {
        await waitFor(() =>
          expect(
            Object.values(usePendingSandboxSendStore.getState().sends),
          ).toMatchObject([{ text, request: { chatId: node.chatId } }]),
        );
      }
    },
  );
});
