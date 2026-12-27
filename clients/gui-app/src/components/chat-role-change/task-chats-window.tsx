import { useMemo, useState, type ReactNode } from "react";
import { BotMessageSquare, Search } from "lucide-react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { ChatsHeading } from "@/components/chat-role-change/chats-heading";
import { RoleChangeQuestions } from "@/components/chat-role-change/role-change-questions";
import {
  useChatPicking,
  type ChatPicking,
} from "@/components/chat-role-change/use-chat-picking";
import { useOfferedPlacesOf } from "@/components/chat-role-change/use-offered-places-of";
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
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { useEpicStore } from "@/hooks/use-epic-store";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { forgetDoneChange } from "@/lib/chat-role-change/change-chat-role";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

const TITLE = "Bots, threads and workers";
const FIND_A_CHAT = "Find a chat";

/** The entry of the task's menu. It asks the computers while the menu is open. */
export function TaskChatsMenuItem(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  const { epicId } = props;
  const chats = useEpicStore((state) => state.chats);
  const own = useMemo(() => chats.allIds.map((id) => chats.byId[id]), [chats]);
  const canChange = useOfferedPlacesOf(epicId, own).size > 0;
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={useHostIds(chats)} />
      {canChange ? (
        <DropdownMenuItem
          onSelect={() => {
            // What was changed before is no news in the window.
            forgetDoneChange(epicId);
            props.onSelect();
          }}
        >
          <BotMessageSquare />
          {TITLE}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function useHostIds({ allIds, byId }: ChatsSlice): readonly string[] {
  return useMemo(
    () => [...new Set(allIds.flatMap((id) => byId[id].hostId ?? []))],
    [allIds, byId],
  );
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
          lit: { chatIds: [inFront], from: "before" },
          open: new Set([group.top.id]),
        };
  });
  const picking = useChatPicking(epicId, view, setView);
  const [search, setSearch] = useState("");
  const wanted = search.trim();
  const found = wanted === "" ? groups : groupsWithName(groups, wanted);
  return (
    <DialogContent
      layout="banded"
      showCloseButton={false}
      aria-describedby={undefined}
      className="flex h-150 flex-col sm:max-w-[min(42rem,calc(100%-2rem),var(--safe-area-width))]"
      onEscapeKeyDown={(event) => {
        if (picking.picked.length === 0) return;
        event.preventDefault();
        picking.change({ ...view, lit: null });
      }}
    >
      <AskWhatCanChange epicId={epicId} hostIds={useHostIds(rows)} />
      <RoleChangeQuestions epicId={epicId} />
      <DialogHeader className="flex-row flex-wrap items-center justify-between">
        <DialogTitle size="lg">{TITLE}</DialogTitle>
        {/* The header keeps room for a close button, which is not here. */}
        <InputGroup className="-mr-7 grow max-sm:basis-full sm:max-w-60 sm:basis-0">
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
      <NowView
        groups={found}
        isSearched={wanted !== ""}
        state={view}
        onStateChange={picking.change}
        pickable={picking.pickable}
        count={areWhole ? nowCounts(pairs) : null}
        slot={<ChatsHeading epicId={epicId} picking={picking} />}
        notKnownLine={notKnownLine}
        nowRowEnd={nowRowEndWith(picking)}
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
      <DialogFooter>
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

function nowRowEndWith(
  picking: ChatPicking,
): (chat: BeforeNowChat) => ReactNode {
  return (chat) => <ChatChangeRowEnd chatId={chat.id} picking={picking} />;
}
