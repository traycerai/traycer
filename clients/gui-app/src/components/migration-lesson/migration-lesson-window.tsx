import { useEffect, useEffectEvent, useMemo, type ReactNode } from "react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { RoleChangeHeading } from "@/components/chat-role-change/role-change-heading";
import { RoleChangeQuestions } from "@/components/chat-role-change/role-change-questions";
import {
  archivedChats,
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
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
import {
  subscribeDoneChange,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";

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
  const showDone = useEffectEvent(({ chatIds, place }: DoneChange) => {
    const { open } = visit.view;
    changeLesson(visit, {
      view: {
        lit: { chatId: chatIds[0], from: "before" },
        open: place.kind === "bot" ? open : new Set(open).add(place.botChatId),
      },
    });
  });
  useEffect(
    () =>
      subscribeDoneChange(epicId, (done) => {
        showDone(done);
      }),
    [epicId],
  );
  const failed = visit.save === "failed";
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={hostIds} />
      <RoleChangeQuestions epicId={epicId} />
      <DialogHeader>
        <DialogTitle size="lg">What changed in this task</DialogTitle>
        <DialogDescription>
          Chats an agent started inside another chat are workers now. All others
          are bots.
        </DialogDescription>
      </DialogHeader>
      <BeforeNowView
        pairs={pairs}
        state={visit.view}
        onStateChange={(view) => {
          changeLesson(visit, { view });
        }}
        nowSlot={<RoleChangeHeading epicId={epicId} />}
        showsNumbers={areWhole}
        archived={archived}
        notKnownLine={notKnownLine}
        nowRowEnd={nowRowEnd}
      />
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
