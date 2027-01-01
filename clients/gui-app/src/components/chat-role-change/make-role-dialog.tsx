import { useHoldChat } from "@/hooks/chats/use-chat-lookups";
import { useRequireWholeChatList } from "@/hooks/chats/use-whole-chat-list-demand";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicStore } from "@/hooks/use-epic-store";
import { changeChatRole } from "@/lib/chat-role-change/change-chat-role";
import { refusalWords } from "@/lib/chat-role-change/refusal-words";
import { holdRefusalOf } from "@/lib/chat-role-change/role-change-windows";
import {
  roleChangeKey,
  useChatChange,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import {
  offeredPlaces,
  useComputerIsOff,
  useLacksRoleChange,
  useSupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { displayTitle } from "@/lib/display-title";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { countOf } from "@/lib/task-bots/bot-rules-copy";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The changes that are asked for by name, and only go up. */
type Making =
  | { readonly from: "agent"; readonly to: "thread" | "bot" }
  | { readonly from: "thread"; readonly to: "bot" };

type MakeRoleDialogProps = Making & {
  readonly epicId: string;
  readonly chatId: string;
  readonly title: string;
  readonly close: () => void;
};

/**
 * Asks before a worker becomes a thread or a bot, or a thread a bot, and makes
 * the change. It goes when the chat is no longer what it was opened for, or
 * its computer cannot make the change any more.
 */
export function MakeRoleDialog(props: MakeRoleDialogProps): ReactNode {
  useHoldChat(props.chatId);
  useRequireWholeChatList(true);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null ||
    chat.hostId === null ||
    chat.chatKind !== props.from ? null : (
    <Asking {...props} chat={chat} hostId={chat.hostId} />
  );
}

function Asking(
  props: MakeRoleDialogProps & {
    readonly chat: ChatProjection;
    readonly hostId: string;
  },
): ReactNode {
  const { epicId, chatId, title, from, to, chat, hostId, close } = props;
  const place = usePlace(chatId, to);
  const whole = useEpicStore(
    (state) => state.chatRecordListWithoutAgents !== true,
  );
  const lacksChange = useLacksRoleChange(hostId);
  const supported = useSupportedChanges(epicId, hostId);
  const isOff = useComputerIsOff(hostId);
  const computer = useComputerName(hostId);
  const wayTo = useRoleChangeWay();
  const change = useChatChange(epicId, chat);
  // A refusal of an earlier press, made elsewhere, is not this dialog's.
  const [pressed, setPressed] = useState(false);
  const isUp = useRef(false);
  const isDrawn = whole && !lacksChange && place !== null;
  useEffect(
    () => (pressed && isDrawn ? holdRefusalOf(epicId, chatId) : undefined),
    [pressed, isDrawn, epicId, chatId],
  );
  useEffect(() => {
    isUp.current = true;
    return () => {
      isUp.current = false;
    };
  }, []);
  if (!isDrawn) return null;
  const isPending = change?.kind === "on-its-way";
  // It is asked once this is open; the menu knows only that it can be asked.
  const cannot =
    supported !== null && !offeredPlaces(supported, from).includes(to);
  const refused = pressed && change?.kind === "refused" ? change : null;

  const make = async (): Promise<void> => {
    setPressed(true);
    const key = roleChangeKey(readCloudChatViewerId(), epicId, chatId);
    const chats = [{ id: chatId, kind: from }];
    await changeChatRole({ epicId, hostId, chats, place }, wayTo(hostId));
    const end = useRoleChangeStore.getState().changes.get(key);
    if (end?.kind !== "refused" && isUp.current) close();
  };

  return (
    <MakeRoleQuestion
      chatId={chatId}
      title={title}
      from={from}
      place={place}
      isPending={isPending}
      // Pressed on a computer that is off, it says so.
      cannotMake={cannot || (supported === null && !isOff)}
      returnFocusTo={null}
      close={close}
      onMake={() => {
        void make();
      }}
    >
      <AskWhatCanChange epicId={epicId} hostIds={[hostId]} />
      {cannot ? (
        <p role="alert">
          {hostLabelAtSentenceStart(computer)} can’t make this change.
        </p>
      ) : null}
      {refused === null ? null : (
        <p role="alert">{refusalWords(refused.refusal, { computer, chat })}</p>
      )}
    </MakeRoleQuestion>
  );
}

/** What is asked before a change, and its two buttons. It sends nothing. */
export function MakeRoleQuestion(props: {
  readonly chatId: string;
  readonly title: string;
  readonly from: Making["from"];
  readonly place: ChatRolePlace;
  readonly isPending: boolean;
  readonly cannotMake: boolean;
  /** The control that opened it, `null` for what had the focus. */
  readonly returnFocusTo: OverlayActivation | null;
  readonly close: () => void;
  readonly onMake: () => void;
  /** What stands between the sentences and the buttons. */
  readonly children?: ReactNode;
}): ReactNode {
  const { place, isPending, close } = props;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent returnFocusTo={props.returnFocusTo}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Make “{props.title}” a {place.kind}?
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {props.from === "thread" ? (
              "This thread will become an independent bot. Its nested threads will stay with it. You can’t turn it back into a thread."
            ) : (
              <WorkerSentences chatId={props.chatId} place={place} />
            )}
          </DialogDescription>
        </DialogHeader>
        {props.children}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {isPending ? "Close" : "Cancel"}
          </Button>
          <Button
            disabled={isPending || props.cannotMake}
            onClick={props.onMake}
          >
            {isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Make {place.kind}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Where the chat goes, `null` while nothing there can take it. */
function usePlace(chatId: string, to: Making["to"]): ChatRolePlace | null {
  const state = useEpicStore((all) => all);
  return to === "bot" ? { kind: "bot" } : workerThreadPlace(state, chatId);
}

function WorkerSentences(props: {
  readonly chatId: string;
  readonly place: ChatRolePlace;
}): ReactNode {
  const { chatId, place } = props;
  const chats = useEpicStore((state) => state.chats);
  const workers = workersBelow(chats, chatId);
  const parentId = place.kind === "thread" ? place.parentChatId : null;
  const parent = parentId === null ? null : chatRow(chats.byId, parentId);
  return [
    parent === null
      ? "This worker will become an independent bot in this task."
      : `This worker will become a thread under ${displayTitle(
          parent.title,
          parent.chatKind === "thread" ? "thread" : "bot",
        )}.`,
    ...(workers === 0
      ? []
      : [`Its ${countOf(workers, "worker")} will stay with it.`]),
    "The earlier conversation stays above your first new message. You can’t turn it back into a worker.",
  ].join(" ");
}

/** How many workers that are not archived stand below the chat. */
function workersBelow(
  chats: {
    readonly allIds: readonly string[];
    readonly byId: Readonly<Record<string, ChatProjection>>;
  },
  chatId: string,
): number {
  const below = new Map<string, ChatProjection[]>();
  for (const id of chats.allIds) {
    const chat = chatRow(chats.byId, id);
    if (chat === null || chat.chatKind !== "agent" || chat.parentId === null)
      continue;
    below.set(chat.parentId, [...(below.get(chat.parentId) ?? []), chat]);
  }
  const seen = new Set([chatId]);
  const next = [chatId];
  let count = 0;
  for (let id = next.pop(); id !== undefined; id = next.pop())
    for (const chat of below.get(id) ?? []) {
      if (seen.has(chat.id)) continue;
      seen.add(chat.id);
      next.push(chat.id);
      if (chat.archivedAt === null) count += 1;
    }
  return count;
}
