import {
  use,
  useContext,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import type { MentionAttachment } from "@traycer/protocol/common/composer-mention-attrs";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ListedChatRow } from "@/components/chat/agent-reference-resolution";
import { useTaskReference } from "@/components/chat/task-reference-chip";
import { useListedChatRows } from "@/components/chat/use-listed-chat-rows";
import {
  openListedTaskChat,
  openTaskChat,
} from "@/components/task-bots/task-panel/task-panel-open";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { openEpicInBackground } from "@/lib/commands/actions/open-epic-in-background";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { cn } from "@/lib/utils";

/** What an @-mention in a sent message names: a task, or a chat of one. */
type MentionTarget =
  | { readonly kind: "task"; readonly taskId: string }
  | {
      readonly kind: "chat";
      readonly taskId: string;
      readonly chatId: string;
    };

/**
 * What an @-mention in a sent message opens, or `null` for a mention that
 * names nothing to open here.
 */
export function mentionTarget(
  mention: MentionAttachment,
): MentionTarget | null {
  if (!("epicId" in mention)) return null;
  const taskId = mention.epicId;
  if (mention.contextType === "epic") return { kind: "task", taskId };
  if (mention.contextType !== "chat" && mention.contextType !== "bot") {
    return null;
  }
  const chatId =
    mention.contextType === "chat" ? mention.chatId : mention.botTrunkChatId;
  // A chat or a bot whose chat the mention does not record opens its task.
  return chatId === null
    ? { kind: "task", taskId }
    : { kind: "chat", taskId, chatId };
}

/**
 * What a click on a mention comes to, decided at the click from what the
 * window knows then: it opens, or nothing opens and a notice says why.
 */
type MentionOpening =
  | {
      readonly kind: "open";
      readonly run: (event: MouseEvent<HTMLButtonElement>) => void;
    }
  | { readonly kind: "gone"; readonly notice: string }
  | { readonly kind: "not-allowed"; readonly notice: string }
  | { readonly kind: "not-ready"; readonly notice: string };

const TASK_UNAVAILABLE: MentionOpening = {
  kind: "not-allowed",
  notice: "This task isn't available",
};
const TASK_NOT_READY: MentionOpening = {
  kind: "not-ready",
  notice: "This task can't be opened yet",
};
const CHAT_GONE: MentionOpening = {
  kind: "gone",
  notice: "This chat is no longer in the task",
};
const CHAT_AMBIGUOUS: MentionOpening = {
  kind: "not-allowed",
  notice: "This mention could name more than one chat",
};
const CHAT_NOT_READY = {
  kind: "not-ready",
  notice: "This chat can't be opened yet",
} as const satisfies MentionOpening;

type ChipProps = ComponentProps<"button"> & {
  readonly children: ReactNode;
};

/**
 * A sent @-mention's chip as the control that opens what it names, with the
 * chip's own look: only the pointer and a key's focus ring tell it is one. It
 * takes the props a tooltip's trigger hands its child.
 *
 * - A task opens as a task's chip in a message does, and only once that
 *   chip's verdict says the person can open it.
 * - A chat of the open task is found among the task's listed chats, under
 *   whoever owns it, and opens as a chat of the task panel does.
 * - A chat of another task opens that task on that chat, under the same
 *   verdict as a task.
 */
export function MentionOpenButton(
  props: ChipProps & {
    readonly target: MentionTarget;
    readonly title: string;
  },
): ReactNode {
  const { target, title, ...rest } = props;
  const openEpicId = useMaybeOpenEpicId();
  if (target.kind === "chat" && target.taskId === openEpicId) {
    return <ChatChip {...rest} taskId={target.taskId} chatId={target.chatId} />;
  }
  return (
    <TaskChip
      {...rest}
      taskId={target.taskId}
      focusChatId={target.kind === "chat" ? target.chatId : null}
      label={title}
    />
  );
}

/** How far a press may move and still be a click, not a drag. */
const CLICK_SLOP_PX = 4;

/**
 * The one button every kind draws, which acts on what the click resolves
 * to. A press takes no focus, so a tap selects no message for its actions,
 * while a key still reaches it. A drag that starts on it opens nothing, even
 * one released on it.
 */
function ChipButton(
  props: ChipProps & {
    readonly resolve: () => MentionOpening;
  },
): ReactNode {
  const { resolve, className, onClick, onMouseDown, ...rest } = props;
  const press = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const act = (event: MouseEvent<HTMLButtonElement>): void => {
    const start = press.current;
    press.current = null;
    if (
      start !== null &&
      (Math.abs(event.clientX - start.x) > CLICK_SLOP_PX ||
        Math.abs(event.clientY - start.y) > CLICK_SLOP_PX)
    ) {
      return;
    }
    const opening = resolve();
    if (opening.kind === "open") {
      opening.run(event);
      return;
    }
    toast.error(opening.notice);
  };
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        className,
        "cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
      )}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        press.current = { x: event.clientX, y: event.clientY };
        event.preventDefault();
      }}
      onClick={(event) => {
        onClick?.(event);
        act(event);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) act(event);
      }}
    />
  );
}

function TaskChip(
  props: ChipProps & {
    readonly taskId: string;
    /** A chat of the task to land on, or `null` for the task's own landing. */
    readonly focusChatId: string | null;
    readonly label: string;
  },
): ReactNode {
  const { taskId, focusChatId, label, ...rest } = props;
  const queryClient = useContext(QueryClientContext);
  const requester = useTaskRecordRequester(useOptionalHostClient());
  if (queryClient === undefined || requester === null) {
    return <ChipButton {...rest} resolve={() => TASK_NOT_READY} />;
  }
  return (
    <CheckedTaskChip
      {...rest}
      taskId={taskId}
      focusChatId={focusChatId}
      label={label}
      requester={requester}
    />
  );
}

function CheckedTaskChip(
  props: ChipProps & {
    readonly taskId: string;
    readonly focusChatId: string | null;
    readonly label: string;
    readonly requester: HostClient<HostRpcRegistry>;
  },
): ReactNode {
  const { taskId, focusChatId, label, requester, ...rest } = props;
  const reference = useTaskReference(taskId, requester);
  const navigate = useNavigate();
  const router = useRouter();
  const resolve = (): MentionOpening => {
    if (reference.kind === "not-a-task") return TASK_UNAVAILABLE;
    if (reference.kind === "unsettled") return TASK_NOT_READY;
    const title = reference.title ?? label;
    return {
      kind: "open",
      run: (event) => {
        if (event.metaKey || event.ctrlKey || event.button === 1) {
          openEpicInBackground(taskId, title, "message_mention_chip");
          return;
        }
        if (focusChatId === null) {
          openEpicFromList(navigate, taskId, router.state.location.pathname, {
            title,
            source: "message_mention_chip",
          });
          return;
        }
        Analytics.getInstance().track(AnalyticsEvent.TaskOpened, {
          source: "message_mention_chip",
        });
        activateTabIntent(
          navigate,
          openEpicFromListIntent({
            epicId: taskId,
            focus: {
              focusArtifactId: focusChatId,
              focusAgentPublicId: undefined,
              focusedAt: Date.now(),
              focusThreadId: undefined,
              migrationSource: undefined,
            },
            name: title,
            replaceEmptyDraftId: null,
          }),
          undefined,
        );
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

/**
 * A chat of the open task, found among the chats its list names under every
 * owner, as an agent's reference chip finds it. A chat it names under no
 * owner is gone, and one it names under several could be either; neither
 * opens.
 */
function ChatChip(
  props: ChipProps & {
    readonly taskId: string;
    readonly chatId: string;
  },
): ReactNode {
  const { taskId, chatId, ...rest } = props;
  const rows = useListedChatRows();
  const mobileTarget = use(MobileTileOpenTargetContext);
  const resolve = (): MentionOpening => {
    const matches = rows.filter((row) => row.record.id === chatId);
    if (matches.length === 0) return CHAT_GONE;
    if (matches.length > 1) return CHAT_AMBIGUOUS;
    const row: ListedChatRow = matches[0];
    if (row.pendingMove) return CHAT_NOT_READY;
    // The person's own chat is the projection's, which knows a bot from a
    // thread; another person's is opened as the list names it.
    const own =
      row.projectionOwnerUserId !== undefined &&
      row.projectionOwnerUserId === row.ownerUserId;
    const opened = (): boolean =>
      own
        ? openTaskChat(taskId, chatId, mobileTarget)
        : openListedTaskChat(
            taskId,
            {
              chatId,
              name: row.record.name,
              ownerHostId: row.record.hostId,
              ownerUserId: row.ownerUserId,
              pendingMove: row.pendingMove,
            },
            mobileTarget,
          );
    return {
      kind: "open",
      run: () => {
        if (!opened()) toast.error(CHAT_NOT_READY.notice);
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}
