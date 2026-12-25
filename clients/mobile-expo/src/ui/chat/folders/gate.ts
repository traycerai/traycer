import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  type QueueEditSession,
  useQueueEditWorkspace,
} from "@/components/epic-canvas/renderers/use-queue-edit-workspace";
import { QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE } from "@/components/home/host-workspace-selector/workspace-run-item";
import {
  deriveWorktreeBindingWorkspaceAvailability,
  effectiveMissingWorktreePaths,
  sendBlockingMissingWorktreePaths,
} from "@/lib/composer/workspace-composer-availability";
import { teardownHolderSetDrifted } from "@/lib/worktree/owner-teardown-snapshot";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { seededWorktreeIntentForDisplay } from "@/stores/chats/chat-session-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { Chat, ChatSession, ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { HostRead, useHostRead } from "../../create/read";
import { useNavigator } from "../../shell/navigator";
import { useChatState } from "../segments/cards/session";
import { askToLeave } from "./LeaveSheet";
import { heldBySend } from "./leaving";
import { type FolderPlace, folderKey } from "./state";

const taskFolders = new HostRead("worktree.listBindingsForEpic", undefined);
const worktreeRules = new HostRead("config.worktrees.get", undefined);
const RETRY_MS = 5_000;
const NONE: readonly string[] = [];
const NO_PARAMS = {};

export interface FolderGate {
  /** Why a message, or a saved edit, can't go with these folders. */
  readonly blocked: string | null;
  /**
   * Whether it can go now. When it would stop running commands, asks first,
   * answers false, and calls `again` once the person agrees.
   */
  readonly mayLeave: (again: () => void) => boolean;
}

/** Mount it once for each open chat: it keeps a queued message's own folder picks. */
export function useFolderGate({
  computer,
  hostId,
  chat,
  session,
  edit,
  active,
}: {
  computer: ComputerClient;
  hostId: string;
  chat: Chat;
  session: ChatSession | null;
  edit: QueueEditSession | null;
  active: boolean;
}): FolderGate {
  const navigator = useNavigator();
  const { remote } = computer;
  const epicId = session?.epicId ?? "";
  const binding = useChatState(session, (s) => s.worktreeBinding, null);
  const known = useChatState(session, (s) => s.snapshotLoaded, false);
  const gone = useChatState(session, (s) => s.missingWorktreePaths, NONE);
  const delivery = useChatState(session, (s) => s.messageDelivery, null);
  const carries = useChatState(
    session,
    (s) => s.queuedWorktreeIntentProtocolSupported,
    null,
  );
  const queued = useChatState(
    session,
    (s) => {
      const item = s.queue.items.find(
        (row) => row.queueItemId === edit?.queueItemId,
      );
      return item?.kind === "prompt" ? (item.worktreeIntent ?? null) : null;
    },
    null,
  );
  const editing = useQueueEditWorkspace({
    hostId,
    epicId,
    chatId: chat.id,
    edit,
    rowWorktreeIntent: queued,
    seeded: useMemo(
      () => seededWorktreeIntentForDisplay(delivery, binding),
      [delivery, binding],
    ),
    binding,
    carriesWorktreeIntent: carries,
    missingWorktreePaths: gone,
  });

  const key = worktreeStagingKeyString({
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: chat.id,
  });
  const staged = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[key],
  );
  const missing =
    editing?.missingWorktreePaths ??
    effectiveMissingWorktreePaths(
      gone,
      new Set(staged?.entries.map((entry) => entry.workspacePath)),
    );

  // The computer checks the disk again on each read, so a folder that was put
  // back lets the chat send as soon as the person returns to it.
  useEffect(() => {
    if (!active || remote === null || session === null) return;
    let current = true;
    request(remote, "worktree.getBinding", {
      epicId: session.epicId,
      ownerKind: "chat",
      ownerId: session.chatId,
    }).then(
      (answer) => {
        if (current)
          session.store
            .getState()
            .refreshMissingWorktreePaths(answer.missingWorktreePaths);
      },
      // The chat keeps what it last knew; sending checks the disk as well.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [active, remote, session]);

  // A chat with no folders of its own runs in the task's.
  const unbound =
    known &&
    binding?.workspaceMode !== "folderless" &&
    (binding?.entries.length ?? 0) === 0;
  const listed = useHostRead(
    taskFolders,
    remote,
    unbound && active ? { epicId } : null,
  );
  // Nothing can be sent until this answers. Each failure is a new error, so
  // it is asked again until it does.
  const { error: unlisted, refresh: list } = listed;
  useEffect(() => {
    if (unlisted === null || !active) return;
    const timer = setTimeout(() => void list(), RETRY_MS);
    return () => clearTimeout(timer);
  }, [unlisted, list, active]);
  const version = remote?.unaryVersion("config.worktrees.get") ?? null;
  const rules = useHostRead(
    worktreeRules,
    remote,
    missing.length > 0 && version?.major === 1 && version.minor >= 1
      ? NO_PARAMS
      : null,
  );
  const recovers = rules.error === null && rules.data?.recoverMissing === true;

  const blocked =
    editing?.foldersBlocked === true
      ? QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE
      : deriveWorktreeBindingWorkspaceAvailability(
          binding,
          known,
          {
            count: listed.data?.rows.length ?? null,
            didResolutionFail: listed.error !== null,
          },
          sendBlockingMissingWorktreePaths(missing, recovers),
        ).disabledHint;

  // What the person last agreed to stop. A send that would stop anything else,
  // or go anywhere else, asks again.
  const agreed = useRef<{
    readonly intent: unknown;
    readonly holders: readonly WorktreeBusyHolder[];
  } | null>(null);
  const mayLeave = useCallback(
    (again: () => void): boolean => {
      if (session === null) return true;
      const place: FolderPlace = { computer, hostId, chat, session, edit };
      const read = () => ({
        intent:
          useWorktreeIntentStagingStore.getState().intentByKey[
            worktreeStagingKeyString(folderKey(place))
          ],
        holders: heldBySend(place),
      });
      const now = read();
      const before = agreed.current;
      agreed.current = null;
      if (
        now.holders.length === 0 ||
        (before !== null &&
          before.intent === now.intent &&
          !teardownHolderSetDrifted(before.holders, now.holders))
      )
        return true;
      askToLeave(navigator, {
        choice: edit === null ? "submit" : "save",
        holders: now.holders,
        go: () => {
          agreed.current = now;
          again();
          return Promise.resolve(null);
        },
      });
      return false;
    },
    [computer, hostId, chat, session, edit, navigator],
  );
  return { blocked, mayLeave };
}

export interface ChatRoot {
  readonly root: string;
  readonly name: string;
}

/** Where the chat's files are, primary first. Null until the chat has said. */
export function useChatRoots(
  session: ChatSession | null,
): readonly ChatRoot[] | null {
  const binding = useChatState(session, (s) => s.worktreeBinding, null);
  const known = useChatState(session, (s) => s.snapshotLoaded, false);
  return useMemo(
    () =>
      known
        ? [...(binding?.entries ?? [])]
            .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
            .map((entry) => ({
              root: entry.worktreePath ?? entry.workspacePath,
              name: workspaceFolderName(entry.workspacePath),
            }))
        : null,
    [binding, known],
  );
}
