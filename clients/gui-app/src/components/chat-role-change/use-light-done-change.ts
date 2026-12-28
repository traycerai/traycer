import { useEffect, useEffectEvent, useMemo } from "react";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import {
  withLit,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import {
  subscribeDoneChange,
  useChatsWithChange,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";

/**
 * Lights each chat of the task whose change is done, where it stands now. It gives
 * the `view` in which that chat is always shown, and so is one whose change is on
 * its way or was refused.
 */
export function useLightDoneChange(props: {
  readonly epicId: string;
  readonly chatIds: readonly string[];
  readonly pairs: readonly BeforeNowPair[];
  readonly view: BeforeNowState;
  readonly onViewChange: (view: BeforeNowState) => void;
}): BeforeNowState {
  const { epicId, pairs, view } = props;
  const showDone = useEffectEvent(({ chatId }: DoneChange) => {
    props.onViewChange({
      ...withLit(view, pairs, { chatId, from: "before" }),
      changed: new Set([...view.changed, chatId]),
    });
  });
  useEffect(
    () =>
      subscribeDoneChange(epicId, (done) => {
        showDone(done);
      }),
    [epicId],
  );
  const others = useChatsWithChange(epicId, props.chatIds);
  return useMemo(
    () => ({ ...view, changed: new Set([...view.changed, ...others]) }),
    [view, others],
  );
}
