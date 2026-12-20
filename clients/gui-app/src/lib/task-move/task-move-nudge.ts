import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";

/**
 * The computers of a move: each source of a moving agent or folder, and the
 * target. `owing` are those that still owe a step by the move as last read: a
 * source with an agent not yet published or a folder not yet packed, the
 * target with an agent published but not adopted or a folder packed but not
 * ready.
 */
export function moveNudgeHosts(
  move: TaskMove,
  agentHosts: ReadonlyMap<string, string>,
): { readonly all: readonly string[]; readonly owing: readonly string[] } {
  const all = new Set<string>();
  const owing = new Set<string>();
  const { targetHostId } = move;
  if (targetHostId !== null) all.add(targetHostId);
  for (const chat of move.chats) {
    const source = agentHosts.get(chat.chatId);
    if (source !== undefined) {
      all.add(source);
      if (chat.state === "pending") owing.add(source);
    }
    if (
      targetHostId !== null &&
      (chat.state === "published" ||
        chat.state === "copying" ||
        chat.state === "copied")
    ) {
      owing.add(targetHostId);
    }
  }
  for (const folder of move.folders) {
    all.add(folder.sourceHostId);
    if (folder.state === "pending") owing.add(folder.sourceHostId);
    if (targetHostId !== null && folder.state === "packed") {
      owing.add(targetHostId);
    }
  }
  return { all: [...all], owing: [...owing] };
}

/** Changes whenever the move's state or any of its items' states changes. */
export function moveNudgeSignature(move: TaskMove): string {
  return [
    move.moveId,
    move.state,
    ...move.chats.map((chat) => chat.state),
    "|",
    ...move.folders.map((folder) => folder.state),
  ].join(",");
}
