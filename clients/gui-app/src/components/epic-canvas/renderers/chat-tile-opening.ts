import { useMemo } from "react";
import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBinding,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host/worktree-schemas";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type { OpeningRows } from "@/stores/chats/rendered-messages";
import {
  selectOpeningHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";

/** The chat a new task's first message was sent to, as its tile names it. */
export interface OpeningChat {
  readonly userId: string | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

/** What the tile draws of a new task's first message while it is on its way. */
export interface ChatTileOpening {
  readonly rows: OpeningRows;
  readonly settings: ChatRunSettings;
}

type OpeningFields = Pick<
  InitialChatHandoff,
  "content" | "browserAnnotations" | "settings" | "createdAt" | "followUps"
> & { readonly messageId: string; readonly userId: string };

function openingFieldsOf(
  handoff: InitialChatHandoff | null,
): OpeningFields | null {
  if (handoff === null || handoff.messageId === null || handoff.userId === null)
    return null;
  return {
    messageId: handoff.messageId,
    userId: handoff.userId,
    content: handoff.content,
    browserAnnotations: handoff.browserAnnotations,
    settings: handoff.settings,
    createdAt: handoff.createdAt,
    followUps: handoff.followUps,
  };
}

/**
 * A new task's first message and the messages queued behind it, from the
 * handoff Send saved, while that handoff is the chat's opening. Field-wise,
 * so the handoff's own status moves re-render nothing here.
 */
export function useChatTileOpening(
  chat: OpeningChat,
  enabled: boolean,
): ChatTileOpening | null {
  const fields = useInitialChatHandoffStore(
    useShallow((state) =>
      enabled ? openingFieldsOf(selectOpeningHandoff(state, chat)) : null,
    ),
  );
  return useMemo(() => {
    if (fields === null) return null;
    const sender = { type: "user", userId: fields.userId } as const;
    return {
      settings: fields.settings,
      rows: {
        message: {
          messageId: fields.messageId,
          content: fields.content,
          attachments: [
            ...buildAttachmentsFromJSONContent(fields.content),
            ...(fields.browserAnnotations ?? []),
          ],
          settings: fields.settings,
          timestamp: fields.createdAt,
          sender,
        },
        // After the first message, in the order they were queued.
        followUps: (fields.followUps ?? []).map((item, index) => ({
          messageId: item.messageId,
          // The document the driver sends it as.
          content: { type: "doc", content: plainTextParagraphs(item.text) },
          attachments: [],
          settings: fields.settings,
          timestamp: fields.createdAt + index + 1,
          sender,
        })),
      },
    };
  }, [fields]);
}

/**
 * Queues a message typed before the chat could take it behind the task's
 * first message, for the handoff's driver to send once the first message is
 * delivered, as text with the first message's settings after its turn. A
 * message carrying anything the queue would drop (an image, a mention, an
 * annotation, a file, other settings, a steer) stays in the box until the
 * chat can take it. `false` leaves the box as it is.
 */
export function queueOpeningFollowUp(
  chat: OpeningChat,
  input: ChatComposerSubmitInput,
): boolean {
  const store = useInitialChatHandoffStore.getState();
  const handoff = selectOpeningHandoff(store, chat);
  if (handoff === null || handoff.messageId === null) return false;
  if (!queueCarries(input, handoff.settings)) return false;
  const text = typedText(input.content);
  if (text.trim().length === 0) return false;
  return store.attachFollowUps(
    { hostId: chat.hostId, userId: chat.userId, epicId: chat.epicId },
    chat.chatId,
    handoff.messageId,
    [
      ...(handoff.followUps ?? []),
      { text, messageId: uuidv4(), clientActionId: uuidv4() },
    ],
  );
}

/** Whether a queued follow-up would carry all of `input`. */
function queueCarries(
  input: ChatComposerSubmitInput,
  settings: ChatRunSettings,
): boolean {
  return (
    isPlainText(input.content) &&
    input.attachments.length === 0 &&
    input.restore.browserAnnotations.length === 0 &&
    (input.restore.draftDeliveries ?? []).length === 0 &&
    !input.restartConfirmed &&
    // An ordinary send waits for the turn; a steer into it is not queued.
    input.deliveryPolicy !== "after_safe_point" &&
    jsonValuesEqual(input.settings, settings)
  );
}

/** The nodes a message of only text is made of. */
const PLAIN_TEXT_NODES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "hardBreak",
]);

function isPlainText(content: JsonContent): boolean {
  return (
    PLAIN_TEXT_NODES.has(content.type ?? "") &&
    (content.marks ?? []).length === 0 &&
    (content.content ?? []).every(isPlainText)
  );
}

/**
 * A message of only text as it was typed, one line per paragraph: blank lines
 * and indentation are kept, as an ordinary send keeps them, so the document
 * the driver sends (`plainTextParagraphs`) is the one in the box.
 */
function typedText(content: JsonContent): string {
  return (content.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? [])
        .map((node) => (node.type === "hardBreak" ? "\n" : (node.text ?? "")))
        .join(""),
    )
    .join("\n");
}

/**
 * The folders a new task's first message was sent with, as Send saved them
 * with it, while its chat's own binding has not arrived; no host is asked.
 * An empty selection is known at Send. Only a missing selection is unresolved.
 */
export function useOpeningBinding(
  chat: OpeningChat,
  enabled: boolean,
): WorktreeBinding | null {
  const rows = useInitialChatHandoffStore((state) =>
    enabled ? selectOpeningHandoff(state, chat)?.workspaceBindings : undefined,
  );
  return useMemo(() => openingBindingOf(rows), [rows]);
}

function openingBindingOf(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12> | undefined,
): WorktreeBinding | null {
  if (rows === undefined) return null;
  return {
    entries: rows.map((row) => ({
      workspacePath: row.workspacePath,
      mode: row.mode,
      repoIdentifier: row.repoIdentifier,
      worktreePath: row.worktreePath,
      branch: row.branch,
      isPrimary: row.isPrimary,
      isImported: row.isImported,
      setupState: row.setupState,
      setupTerminalSessionId: null,
      setupExitCode: null,
      setupFailedAt: null,
      createdAt: 0,
    })),
  };
}
