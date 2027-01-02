import { useMemo, type ReactNode } from "react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { ChatPullArea } from "@/components/chat-role-change/chat-pull-area";
import { PullLine } from "@/components/chat-role-change/pull-line";
import { RoleChangeLine } from "@/components/chat-role-change/role-change-line";
import { useLightDoneChange } from "@/components/chat-role-change/use-light-done-change";
import {
  archivedChats,
  beforeNowPairs,
  withoutArchivedWorkerCounts,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import {
  BeforeNowView,
  type ShownSide,
} from "@/components/migration-lesson/before-now-view";
import { FindAChat } from "@/components/migration-lesson/find-a-chat";
import { LessonBottomLine } from "@/components/migration-lesson/lesson-bottom-line";
import {
  isSameChat,
  lessonChats,
} from "@/components/migration-lesson/lesson-chats";
import { changeLesson } from "@/components/migration-lesson/lesson-visits";
import { NotKnownChatLine } from "@/components/migration-lesson/not-known-chat-line";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
import type { MigrationLessonWindow } from "@/components/migration-lesson/use-migration-lesson-window";
import { useSearch } from "@/components/migration-lesson/use-search";
import { useChatTitleSearchSupport } from "@/hooks/chats/use-chat-title-search";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { useEpicStore } from "@/hooks/use-epic-store";

/** With more chats than this they can be searched. */
const MOST_WITHOUT_SEARCH = 10;

/** What the migration made of the person's own chats of the task around. */
export function MigrationLessonContent(props: {
  readonly shown: ShownSide;
  readonly lesson: MigrationLessonWindow;
}): ReactNode {
  const { shown, lesson } = props;
  const { visit, proceed, close } = lesson;
  const epicId = useEpicStore((state) => state.epicId);
  const { rows, areWhole } = useLessonRows();
  const searchesTitles = useChatTitleSearchSupport(useMaybeOpenEpicHandle());
  const chats = useStableItems(
    useMemo(
      () => lessonChats(rows, visit.migratedAt),
      [rows, visit.migratedAt],
    ),
    isSameChat,
  );
  const { pairs, groups, archived } = useMemo(() => {
    const full = beforeNowPairs(chats);
    const sides = searchesTitles ? withoutArchivedWorkerCounts(full) : full;
    return {
      pairs: sides,
      groups: sides.flatMap((pair) => pair.now),
      archived: searchesTitles ? null : archivedChats(chats, sides),
    };
  }, [chats, searchesTitles]);
  const hostIds = useMemo(
    () => [...new Set(rows.allIds.flatMap((id) => rows.byId[id].hostId ?? []))],
    [rows],
  );
  const changeView = (view: BeforeNowState): void => {
    changeLesson(visit, { view });
  };
  const view = useLightDoneChange({
    epicId,
    chatIds: rows.allIds,
    pairs,
    view: visit.view,
    onViewChange: changeView,
  });
  const search = useSearch({
    pairs,
    chats,
    showBefore: true,
    view,
    onViewChange: changeView,
  });
  // What was typed stays when a chat goes.
  const canSearch =
    searchesTitles ||
    search.text !== "" ||
    chats.filter((chat) => !chat.isArchived).length > MOST_WITHOUT_SEARCH;
  const failed = visit.save === "failed";
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
      <DialogHeader className="flex-row flex-wrap items-start gap-x-6">
        <div className="flex min-w-0 grow basis-80 flex-col gap-2">
          <DialogTitle size="lg">What changed in this task</DialogTitle>
          <DialogDescription>
            Chats an agent started inside another chat are workers now. All
            others are bots. They still run on the same computers.
          </DialogDescription>
        </div>
        {canSearch ? (
          <FindAChat value={search.text} onChange={search.onTextChange} />
        ) : null}
      </DialogHeader>
      <ChatPullArea
        groups={groups}
        onSay={() => {
          shown.onSideChange("now");
        }}
      >
        {(pull) => (
          <BeforeNowView
            shown={shown}
            pairs={pairs}
            found={search.found}
            state={view}
            onStateChange={changeView}
            nowSlot={
              <RoleChangeLine
                epicId={epicId}
                otherwise={<PullLine groups={groups} />}
              />
            }
            showsNumbers={areWhole}
            archived={archived}
            notKnownLine={notKnownLine}
            nowRowEnd={ChatChangeRowEnd}
            pull={pull}
          />
        )}
      </ChatPullArea>
      <LessonBottomLine
        checked={visit.hideForOthers}
        onCheckedChange={(hideForOthers) => {
          changeLesson(visit, { hideForOthers });
        }}
        saving={visit.save instanceof AbortController}
        failed={failed}
        buttonLabel="Continue"
        onPress={proceed}
        onClose={failed ? close : null}
      />
    </>
  );
}

function notKnownLine(chat: BeforeNowChat): ReactNode {
  return <NotKnownChatLine chatId={chat.id} />;
}
