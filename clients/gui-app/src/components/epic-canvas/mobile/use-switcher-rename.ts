import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { useCallback } from "react";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicRenameChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import type { SentArtifactRename } from "@/hooks/epic/use-rename-editor";
import { useTerminalRenameFor } from "@/hooks/terminal/use-terminal-rename-for-mutation";
import { useEpicRecordMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { ExpiredEpicWriteOutcomeError } from "@/lib/local-epic-write-outcome";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** The renameable kinds a mobile surface can address, and how they rename. */
export type SwitcherRowKind = "chat" | "artifact" | "terminal";

/**
 * The renameable kind behind a canvas tile, or null for a tile that carries no
 * name of its own (file previews, diffs, output windows, and the rest of the
 * derived kinds). Callers use null to render a title as plain text.
 */
export function tileRenameKind(ref: EpicCanvasTileRef): SwitcherRowKind | null {
  switch (ref.type) {
    case "chat":
      return "chat";
    case "spec":
    case "ticket":
    case "story":
    case "review":
    case "html":
    case "canvas":
    case "file":
      return "artifact";
    case "terminal":
      return "terminal";
    default:
      return null;
  }
}

/**
 * Renames a mobile switcher list row through the same mutations as the desktop
 * sidebar. Current-tile titles use `useRenameCanvasTab`, which also maintains
 * the tile's saved name.
 *
 * `nodeId` is the content id for chats and artifacts, the session id for a raw
 * terminal. `sentArtifact` is an artifact's rename only.
 *
 * The overlay keeps the list's title current until the host's record arrives.
 *
 * A raw `terminal` is deliberately excluded: it is a host session rather than
 * an epic node, has no row in the projection to patch, and its own rename
 * mutation already carries an optimistic `terminal.list` patch.
 */
export function useSwitcherRename(
  epicId: string,
  hostId: string | null,
): (
  kind: SwitcherRowKind,
  nodeId: string,
  title: string,
  sentArtifact: SentArtifactRename | null,
) => void {
  const epicHandle = useOpenEpicHandle();
  const renameChat = useEpicRenameChat();
  // `null`: the node being renamed arrives as an argument to the returned
  // callback, not at hook-call time, and no caller of this hook reads
  // `isPending`.
  const renameArtifact = useEpicRenameArtifact(null, true);
  const resolveClient = useEpicRecordMutationClient();
  const renameTerminal = useTerminalRenameFor(resolveClient({ hostId }));

  const commit = useCallback(
    async (
      kind: SwitcherRowKind,
      nodeId: string,
      title: string,
      sentArtifact: SentArtifactRename | null,
    ): Promise<void> => {
      // Match desktop trimming across the 768px breakpoint, even for terminals.
      // The overlay and RPC need identical text to recognize a landed rename.
      const trimmed = title.trim();
      if (trimmed.length === 0) return;
      if (kind === "terminal") {
        renameTerminal.mutate({ sessionId: nodeId, title: trimmed });
        return;
      }
      if (kind === "artifact") {
        // The mutation hook toasts a refusal.
        await renameArtifact
          .mutateAsync({
            epicId,
            artifactId: nodeId,
            title: trimmed,
            openedOn: sentArtifact?.openedOn,
          })
          .then(
            (result) => sentArtifact?.settled(!result.updated),
            (error: unknown) =>
              sentArtifact?.settled(
                !(error instanceof ExpiredEpicWriteOutcomeError),
              ),
          );
        return;
      }
      // A same-id clone on another host must not receive this rename overlay.
      const projectedHostId =
        epicHandle.store.getState().chats.byId[nodeId]?.hostId ?? hostId;
      const matchesProjection = projectedHostId === hostId;
      // Inline edits bypass the disabled menu item. Check availability
      // before stamping an overlay that would snap back. A local document
      // write cannot fix this because the host's record takes precedence.
      if (
        matchesProjection &&
        resolveChatWriteRoute({
          chatsById: epicHandle.store.getState().chats.byId,
          isChatRow: true,
          nodeId,
        }) === "unavailable"
      ) {
        return;
      }
      const requestId = matchesProjection
        ? await epicHandle.store.getState().beginRenameMutation(nodeId, trimmed)
        : null;
      // Retire rides the `mutateAsync` promise - never a per-call
      // `onSettled`, which TanStack drops on unmount and replaces on a
      // consecutive `mutate()`. Contract note in `use-rename-canvas-tab.ts`.
      const retire = async (outcome: "landed" | "failed"): Promise<void> => {
        if (requestId === null) return;
        await epicHandle.store
          .getState()
          .retirePendingMutation(requestId, outcome);
      };
      const landed = async (): Promise<void> => {
        await retire("landed");
      };
      const failed = async (): Promise<void> => {
        await retire("failed");
      };
      settleDetachedEpicMutation(
        renameChat
          .mutateAsync({ epicId, chatId: nodeId, title: trimmed, hostId })
          .then(landed, failed),
        "mobile switcher",
        "chat rename settlement",
      );
    },
    [epicHandle, epicId, hostId, renameArtifact, renameChat, renameTerminal],
  );

  // The returned callback stays VOID-returning, which is what the declared
  // type says and what a DOM handler needs - so the fire-and-forget is made
  // explicit here rather than left as a promise assignable-to-void by
  // accident, and terminated rather than merely discarded: `commit` awaits the
  // overlay stamp, which can reject after the row has already been handed
  // back to the switcher.
  return useCallback(
    (
      kind: SwitcherRowKind,
      nodeId: string,
      title: string,
      sentArtifact: SentArtifactRename | null,
    ): void => {
      if (isProvisionalRecordRow(epicHandle.store.getState(), nodeId)) {
        sentArtifact?.settled(true);
        return;
      }
      settleDetachedEpicMutation(
        commit(kind, nodeId, title, sentArtifact),
        "mobile switcher",
        "rename commit",
      );
    },
    [commit, epicHandle],
  );
}
