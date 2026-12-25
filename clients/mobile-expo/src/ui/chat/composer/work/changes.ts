import { FILE_EDIT_REASON_COPY } from "@/lib/chat/file-edit-reason-copy";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatSession, ComputerClient, Thread } from "../../../../client";
import { call } from "../../../../live/directory/rpc";
import { haptic, toast } from "../../../parts";

interface Contents {
  readonly beforeContent: string | null;
  readonly afterContent: string | null;
}

async function contentsOf(
  computer: ComputerClient,
  session: ChatSession,
  row: AccumulatedChangeRow,
): Promise<Contents> {
  const { remote } = computer;
  if (remote === null) throw new Error("Not connected.");
  if (row.liveDiff !== null) {
    const { beforeHash, afterHash } = row.liveDiff;
    const answer = await call(
      remote,
      "snapshots.readSnapshotDiff",
      { beforeHash, afterHash },
      null,
    );
    if (answer.reason !== "snapshot")
      throw new Error(FILE_EDIT_REASON_COPY[answer.reason]);
    return answer;
  }
  const state = () => session.store.getState();
  if (row.digest === null) {
    const change = state().accumulatedFileChanges.find(
      ({ filePath }) => filePath === row.filePath,
    );
    if (change === undefined)
      throw new Error("This file has no changes any more.");
    return change;
  }
  let { digest } = row;
  for (;;) {
    const answer = await call(
      remote,
      "chat.readAccumulatedFileChange",
      {
        epicId: session.epicId,
        chatId: session.chatId,
        filePath: row.filePath,
        digest,
      },
      null,
    );
    if (!answer.stale) return answer;
    const now = state().accumulatedFileChangeSummaries.find(
      ({ filePath }) => filePath === row.filePath,
    )?.digest;
    if (now === undefined || now === digest)
      throw new Error("This file changed while it was loading. Try again.");
    digest = now;
  }
}

/** The file from before the chat first edited it to now, as patch text. */
export async function readChange(
  computer: ComputerClient,
  session: ChatSession,
  row: AccumulatedChangeRow,
): Promise<string> {
  const { beforeContent, afterContent } = await contentsOf(
    computer,
    session,
    row,
  );
  return buildSnapshotUnifiedPatch({
    filePath: row.filePath,
    beforeContent,
    afterContent,
    ignoreWhitespace: false,
  });
}

export const turnRuns = (state: ChatSessionState) =>
  resolvedTurnStatus(state, composerTurnStatus(state.runStatus)) !== null;

export const reverting = (state: ChatSessionState) =>
  Object.values(state.pendingActions).some(
    ({ action }) =>
      action === "restoreCheckpoint" ||
      action === "revertFileChanges" ||
      action === "editUserMessage",
  );

/** Why files can't be put back now, or null. */
export function revertRefusal(
  state: ChatSessionState,
  noun: string,
): string | null {
  if (state.access?.role !== "owner")
    return `Only the ${noun} owner can revert files.`;
  if (turnRuns(state))
    return "Wait for the active turn to finish before reverting.";
  return reverting(state) ? "Revert in progress." : null;
}

/** Puts files back as they were. Null means every file. */
export async function revert(
  thread: Thread | null,
  filePaths: readonly string[] | null,
  artifacts: boolean,
): Promise<boolean> {
  const action =
    thread?.session.store
      .getState()
      .revertFileChanges(null, filePaths, artifacts) ?? null;
  const refusal =
    thread === null || action === null
      ? { reason: "Couldn’t undo. Try again." }
      : await thread.settled(action);
  if (refusal !== null) {
    haptic("error");
    toast({ message: refusal.reason, tone: "error" });
    return false;
  }
  haptic("success");
  return true;
}
