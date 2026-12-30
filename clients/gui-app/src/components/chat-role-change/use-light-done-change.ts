import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import {
  withChanged,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import {
  subscribeDoneChange,
  useChatChanges,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";

/**
 * Lights each chat of the task whose change is done, where it stands now, and
 * brings it into sight. So it does with one whose change goes on its way or is
 * refused, without lighting it. It gives the `view` in which they are always
 * shown.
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
      ...withChanged(view, pairs, chatId),
      lit: { chatId, from: "before" },
    });
  });
  useEffect(
    () =>
      subscribeDoneChange(epicId, (done) => {
        showDone(done);
      }),
    [epicId],
  );
  const changes = useChatChanges(epicId, props.chatIds);
  const shown = useRef(changes);
  const show = useEffectEvent((chatIds: readonly string[]) => {
    props.onViewChange(
      chatIds.reduce((held, id) => withChanged(held, pairs, id), view),
    );
  });
  useEffect(() => {
    const before = shown.current;
    shown.current = changes;
    const news = [...changes].flatMap(([id, { kind }]) =>
      before.get(id)?.kind === kind ? [] : [id],
    );
    if (news.length > 0) show(news);
  }, [changes]);
  return useMemo(
    () => ({ ...view, changed: new Set([...view.changed, ...changes.keys()]) }),
    [view, changes],
  );
}
