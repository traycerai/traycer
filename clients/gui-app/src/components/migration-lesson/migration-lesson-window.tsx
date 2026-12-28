import { useMemo, type ReactNode } from "react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { ChatPullArea } from "@/components/chat-role-change/chat-pull-area";
import { PullLine } from "@/components/chat-role-change/pull-line";
import { RoleChangeHeading } from "@/components/chat-role-change/role-change-heading";
import { useLightDoneChange } from "@/components/chat-role-change/use-light-done-change";
import {
  archivedChats,
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import { BeforeNowView } from "@/components/migration-lesson/before-now-view";
import { LessonBottomLine } from "@/components/migration-lesson/lesson-bottom-line";
import { lessonChats } from "@/components/migration-lesson/lesson-chats";
import { changeLesson } from "@/components/migration-lesson/lesson-visits";
import { NotKnownChatLine } from "@/components/migration-lesson/not-known-chat-line";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
import type { MigrationLessonWindow } from "@/components/migration-lesson/use-migration-lesson-window";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEpicStore } from "@/hooks/use-epic-store";

/** What the migration made of the person's own chats of the task around. */
export function MigrationLessonContent(props: {
  readonly lesson: MigrationLessonWindow;
}): ReactNode {
  const { visit, proceed, close } = props.lesson;
  const epicId = useEpicStore((state) => state.epicId);
  const { rows, areWhole } = useLessonRows();
  const { pairs, archived } = useMemo(() => {
    const list = lessonChats(rows, visit.migratedAt);
    const sides = beforeNowPairs(list);
    return { pairs: sides, archived: archivedChats(list, sides) };
  }, [rows, visit.migratedAt]);
  const hostIds = useMemo(
    () => [...new Set(rows.allIds.flatMap((id) => rows.byId[id].hostId ?? []))],
    [rows],
  );
  const changeView = (view: BeforeNowState): void => {
    changeLesson(visit, { view });
  };
  useLightDoneChange(epicId, visit.view, changeView);
  const failed = visit.save === "failed";
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
      <DialogHeader>
        <DialogTitle size="lg">What changed in this task</DialogTitle>
        <DialogDescription>
          Chats an agent started inside another chat are workers now. All others
          are bots.
        </DialogDescription>
      </DialogHeader>
      <ChatPullArea
        groups={pairs.flatMap((pair) => pair.now)}
        onPull={(chatId) => {
          changeView({
            lit: { chatId, from: "now" },
            open: visit.view.open,
          });
        }}
      >
        {(pull) => (
          <BeforeNowView
            pairs={pairs}
            state={visit.view}
            onStateChange={changeView}
            nowSlot={
              <RoleChangeHeading
                epicId={epicId}
                otherwise={<PullLine epicId={epicId} />}
              />
            }
            showsNumbers={areWhole}
            archived={archived}
            notKnownLine={notKnownLine}
            nowRowEnd={nowRowEnd}
            pull={pull}
          />
        )}
      </ChatPullArea>
      <LessonBottomLine
        boxLabel="Don't show for other migrated tasks"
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

function nowRowEnd(chat: BeforeNowChat): ReactNode {
  return <ChatChangeRowEnd chatId={chat.id} />;
}
