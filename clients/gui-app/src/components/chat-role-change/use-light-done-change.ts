import { useEffect, useEffectEvent } from "react";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import {
  subscribeDoneChange,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";

/** Lights each chat of the task whose change is done, where it stands now. */
export function useLightDoneChange(
  epicId: string,
  { open }: BeforeNowState,
  onViewChange: (view: BeforeNowState) => void,
): void {
  const showDone = useEffectEvent(({ chatId, place }: DoneChange) => {
    onViewChange({
      lit: { chatId, from: "before" },
      open: place.kind === "bot" ? open : new Set(open).add(place.botChatId),
    });
  });
  useEffect(
    () =>
      subscribeDoneChange(epicId, (done) => {
        showDone(done);
      }),
    [epicId],
  );
}
