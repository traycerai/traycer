import { useMemo, type ReactNode } from "react";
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
  const chats = useEpicStore((state) => state.chats);
  const { pairs, archived } = useMemo(() => {
    const list = lessonChats(chats, visit.migratedAt);
    const sides = beforeNowPairs(list);
    return { pairs: sides, archived: archivedChats(list, sides) };
  }, [chats, visit.migratedAt]);
  const failed = visit.save === "failed";
  return (
    <>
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
        nowSlot={null}
        archived={archived}
        notKnownLine={notKnownLine}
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
