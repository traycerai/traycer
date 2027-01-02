import { useMemo, useState, type ReactNode } from "react";
import { BotMessageSquare } from "lucide-react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { ChatPullArea } from "@/components/chat-role-change/chat-pull-area";
import { OnceOneCanChange } from "@/components/chat-role-change/once-one-can-change";
import { PullLine } from "@/components/chat-role-change/pull-line";
import { RoleChangeLine } from "@/components/chat-role-change/role-change-line";
import { useHostIdsOfOwnChats } from "@/components/chat-role-change/use-host-ids-of-own-chats";
import { useLightDoneChange } from "@/components/chat-role-change/use-light-done-change";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  archivedChats,
  beforeNowPairs,
  withoutArchivedWorkerCounts,
  chatsOfGroups,
  nowCounts,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import {
  JUST_OPENED,
  NOTHING_LIT_OR_OPEN,
  withLit,
} from "@/components/migration-lesson/before-now-state";
import { NowView } from "@/components/migration-lesson/before-now-view";
import { FindAChat } from "@/components/migration-lesson/find-a-chat";
import {
  isSameChat,
  lessonChats,
} from "@/components/migration-lesson/lesson-chats";
import { NotKnownChatLine } from "@/components/migration-lesson/not-known-chat-line";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
import { useSearch } from "@/components/migration-lesson/use-search";
import { useChatTitleSearchSupport } from "@/hooks/chats/use-chat-title-search";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskChatIdentity } from "@/components/task-bots/chat-authority";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { useChatInActivePane } from "@/components/task-bots/task-panel/use-task-bots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import {
  dropDoneChange,
  useDoneChange,
} from "@/lib/chat-role-change/role-change-store";
import { useEpicShown } from "@/lib/epic-selectors";
import {
  closeTaskChatsWindow,
  useTaskChatsWindowStore,
} from "@/stores/task-bots/task-chats-window-store";

const TITLE = "Bots, threads and workers";

/** The entry of the task's menu. It asks the computers while the menu is open. */
export function TaskChatsMenuItem(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  const { epicId, onSelect } = props;
  const hostIds = useHostIdsOfOwnChats(epicId);
  const done = useDoneChange(epicId);
  return hostIds.length === 0 ? null : (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
      <OnceOneCanChange epicId={epicId} hostIds={hostIds}>
        <DropdownMenuItem
          onSelect={() => {
            // What was changed before is no news in the window. How a change
            // that is still on its way goes, it says.
            if (done !== null) dropDoneChange(epicId, done);
            onSelect();
          }}
        >
          <BotMessageSquare />
          {TITLE}
        </DropdownMenuItem>
      </OnceOneCanChange>
    </>
  );
}

/**
 * The window of the task's surface, open once its menu asked for it. It waits
 * while another task is in front.
 */
export function TaskChatsWindowMount(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const isOpen = useTaskChatsWindowStore(({ tabId }) => tabId === props.tabId);
  const { visible } = useTabSurfaceActivity();
  const shown = useEpicShown();
  return isOpen && visible && shown ? (
    <TaskChatsWindow {...props} onClose={closeTaskChatsWindow} />
  ) : null;
}

/** The person's own chats of the task around as they are now, to change them. */
export function TaskChatsWindow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <EpicViewTabContext value={props.tabId}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
      >
        <Content epicId={props.epicId} onClose={props.onClose} />
      </Dialog>
    </EpicViewTabContext>
  );
}

function Content(props: {
  readonly epicId: string;
  readonly onClose: () => void;
}): ReactNode {
  const { epicId, onClose } = props;
  const { rows, areWhole } = useLessonRows();
  const searchesTitles = useChatTitleSearchSupport(useMaybeOpenEpicHandle());
  const order = useTaskBotOrder(epicId);
  const chats = useStableItems(
    useMemo(() => lessonChats(rows, 0), [rows]),
    isSameChat,
  );
  const { pairs, groups, archived } = useMemo(() => {
    const full = beforeNowPairs(chats);
    const all = searchesTitles ? withoutArchivedWorkerCounts(full) : full;
    const inOrder = ownBotsInOrder(
      all.flatMap((pair) => pair.now),
      ({ top }) => top.id,
      order,
    );
    return {
      pairs: inOrder.map((group) => ({
        id: group.top.id,
        before: [],
        now: [group],
        movedUnder: null,
      })),
      groups: inOrder,
      archived: searchesTitles ? 0 : archivedChats(chats, all).now,
    };
  }, [chats, order, searchesTitles]);
  const hostIds = useMemo(
    () => [...new Set(rows.allIds.flatMap((id) => rows.byId[id].hostId ?? []))],
    [rows],
  );
  const hostId = useEpicSessionHostId();
  const inFront = useChatInActivePane(
    rows.allIds.map((id) => taskChatIdentity(rows.byId[id], hostId)),
  );
  const [visit, setView] = useState(() => {
    const group = groups.find((each) =>
      chatsOfGroups([each]).some(({ id }) => id === inFront),
    );
    if (inFront === null || group === undefined) return NOTHING_LIT_OR_OPEN;
    const lit = { chatId: inFront, from: "before" } as const;
    return {
      ...withLit(NOTHING_LIT_OR_OPEN, pairs, lit),
      open: new Map([[group.top.id, JUST_OPENED]]),
    };
  });
  const view = useLightDoneChange({
    epicId,
    chatIds: rows.allIds,
    pairs,
    view: visit,
    onViewChange: setView,
  });
  const { text, onTextChange, found } = useSearch({
    pairs,
    chats,
    showBefore: false,
    view,
    onViewChange: setView,
  });
  const isPhone = useIsMobileViewport();
  // The list from below takes the page's barrier with it when it closes.
  useBlockingLayerClaim(isPhone);
  return (
    <DialogContent
      layout="banded"
      fillsScreen={isPhone}
      showCloseButton={false}
      aria-describedby={undefined}
      className={
        isPhone
          ? "flex flex-col"
          : "flex h-[min(88dvh,37.5rem)] flex-col sm:max-w-[min(42rem,calc(100%-2rem),var(--safe-area-width))]"
      }
    >
      <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
      <DialogHeader className="flex-row flex-wrap items-center justify-between">
        <div>
          <DialogTitle size="lg">{TITLE}</DialogTitle>
          <PullLine
            groups={(found?.pairs ?? pairs).flatMap(({ now }) => now)}
          />
        </div>
        <FindAChat value={text} onChange={onTextChange} />
      </DialogHeader>
      <ChatPullArea groups={groups} onSay={null}>
        {(pull) => (
          <NowView
            pairs={pairs}
            found={found}
            state={view}
            onStateChange={setView}
            count={areWhole ? nowCounts(pairs) : null}
            slot={<RoleChangeLine epicId={epicId} otherwise={null} />}
            notKnownLine={notKnownLine}
            nowRowEnd={ChatChangeRowEnd}
            pull={pull}
            archived={archived}
          />
        )}
      </ChatPullArea>
      <DialogFooter ref={keepNoticesAbove}>
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function notKnownLine(chat: BeforeNowChat): ReactNode {
  return <NotKnownChatLine chatId={chat.id} />;
}
