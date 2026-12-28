import { useMemo, useState, type ReactNode } from "react";
import { BotMessageSquare, Search } from "lucide-react";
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
  groupsWithName,
  nowCounts,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import {
  NOTHING_LIT_OR_OPEN,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import {
  ArchivedLine,
  NowView,
} from "@/components/migration-lesson/before-now-view";
import { lessonChats } from "@/components/migration-lesson/lesson-chats";
import { NotKnownChatLine } from "@/components/migration-lesson/not-known-chat-line";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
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
const FIND_A_CHAT = "Find a chat";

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
  const order = useTaskBotOrder(epicId);
  const { pairs, groups, archived } = useMemo(() => {
    const list = lessonChats(rows, 0);
    const all = beforeNowPairs(list);
    return {
      pairs: all,
      groups: ownBotsInOrder(
        all.flatMap((pair) => pair.now),
        ({ top }) => top.id,
        order,
      ),
      archived: archivedChats(list, all).now,
    };
  }, [rows, order]);
  const hostIds = useMemo(
    () => [...new Set(rows.allIds.flatMap((id) => rows.byId[id].hostId ?? []))],
    [rows],
  );
  const hostId = useEpicSessionHostId();
  const inFront = useChatInActivePane(
    rows.allIds.map((id) => taskChatIdentity(rows.byId[id], hostId)),
  );
  const [view, setView] = useState((): BeforeNowState => {
    const group = groups.find(({ top, threads, workers }) =>
      [{ chat: top }, ...threads, ...workers].some(
        ({ chat }) => chat.id === inFront,
      ),
    );
    return inFront === null || group === undefined
      ? NOTHING_LIT_OR_OPEN
      : {
          lit: { chatId: inFront, from: "before" },
          open: new Set([group.top.id]),
        };
  });
  useLightDoneChange(epicId, view, setView);
  const [search, setSearch] = useState("");
  const wanted = search.trim();
  const found = wanted === "" ? groups : groupsWithName(groups, wanted);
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
          <PullLine groups={found} />
        </div>
        {/* The header keeps room for a close button, which is not here. */}
        <InputGroup
          className={
            isPhone
              ? "-mr-7 grow basis-full short-landscape:basis-0"
              : "-mr-7 grow max-sm:basis-full sm:max-w-60 sm:basis-0"
          }
        >
          <InputGroupAddon align="inline-start">
            <Search className="size-4" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={FIND_A_CHAT}
            placeholder={FIND_A_CHAT}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </InputGroup>
      </DialogHeader>
      <ChatPullArea groups={groups} onSay={null}>
        {(pull) => (
          <NowView
            groups={found}
            isSearched={wanted !== ""}
            state={view}
            onStateChange={setView}
            count={areWhole ? nowCounts(pairs) : null}
            slot={<RoleChangeLine epicId={epicId} otherwise={null} />}
            notKnownLine={notKnownLine}
            nowRowEnd={ChatChangeRowEnd}
            pull={pull}
          >
            {wanted === "" && areWhole && archived > 0 ? (
              <ArchivedLine count={archived} />
            ) : null}
            {found.length === 0 && wanted !== "" ? (
              <p
                role="status"
                className="px-3 py-2 text-muted-foreground @2xl:px-5"
              >
                No chat with that name.
              </p>
            ) : null}
          </NowView>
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
