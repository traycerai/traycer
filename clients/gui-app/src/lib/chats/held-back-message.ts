import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  keepUnsentMessage,
  moveToUnsentMessages,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

/**
 * What becomes of a message held back because its computer changed owner,
 * wherever it was waiting:
 *
 * - `return`: it never left. It stays in its chat as "Not sent"
 *   ({@link keepHeldBackMessage}). A first message, whose chat is not there,
 *   goes back to the box it was written in.
 * - `unconfirmed`: it may have arrived, also because an earlier try did. It
 *   keeps its ids and is never called unsent.
 * - `end`: there is nothing to give back, as of a reaction.
 */
export function heldBackAnswer(message: {
  readonly hasWords: boolean;
  readonly mayHaveArrived: boolean;
}): "return" | "unconfirmed" | "end" {
  if (!message.hasWords) return "end";
  return message.mayHaveArrived ? "unconfirmed" : "return";
}

/**
 * Moves a message that never left into its chat as "Not sent". `false` where
 * that could not be saved: its source is then still the only copy. Its folders
 * go with it: its chat's next message must not run in them. Of `lastCopy` the
 * row stays in this window even if it could not be saved.
 */
export function keepHeldBackMessage(
  message: Omit<UnsentMessage, "reason" | "unconfirmedActionId">,
  lastCopy: boolean,
): boolean {
  const keep = lastCopy ? keepUnsentMessage : moveToUnsentMessages;
  const kept = keep({ ...message, reason: HOST_OWNER_CHANGED_MESSAGE });
  if (kept || lastCopy) unstageFoldersOf(message);
  return kept;
}

/** Clears its chat's staged folders, unless others were picked since. */
function unstageFoldersOf({
  hostId,
  epicId,
  chatId,
  worktreeIntent,
}: Pick<
  UnsentMessage,
  "hostId" | "epicId" | "chatId" | "worktreeIntent"
>): void {
  const key: WorktreeStagingKey = {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: chatId,
  };
  const staged = readStagedWorktreeIntent(key);
  if (staged === null || !jsonValuesEqual(staged, worktreeIntent)) return;
  const staging = useWorktreeIntentStagingStore.getState();
  staging.releaseIntentForDispatch(
    key,
    staging.revisionByKey[worktreeStagingKeyString(key)] ?? 0,
  );
}
