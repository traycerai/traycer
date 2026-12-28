import { useEffect, useEffectEvent, useRef } from "react";
import type { ChoosingInWindow } from "@/components/chat-choices/use-choosing";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import {
  withChanged,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";

/**
 * Brings each chat into sight whose press has its end, where it stands then,
 * and lights the ones that were chosen. So it does, unlit, with a chat whose
 * list is open when another device moves it.
 */
export function useShowsPressed(props: {
  readonly choosing: ChoosingInWindow;
  /** With the choices in them. */
  readonly pairs: readonly BeforeNowPair[];
  readonly view: BeforeNowState;
  readonly onViewChange: (view: BeforeNowState) => void;
}): void {
  const { pairs, view, onViewChange } = props;
  const { listOf, task } = props.choosing;
  const { notChosen, onTheWay } = task;
  const pressed = useRef(onTheWay);
  const showEnd = useEffectEvent((chatIds: ReadonlySet<string>) => {
    onViewChange(
      [...chatIds].reduce((held, chatId) => {
        const next = withChanged(held, pairs, chatId);
        return notChosen.has(chatId)
          ? next
          : { ...next, lit: { chatId, from: "before" } };
      }, view),
    );
  });
  useEffect(() => {
    const before = pressed.current;
    pressed.current = onTheWay;
    if (onTheWay.size === 0 && before.size > 0) showEnd(before);
  }, [onTheWay]);
  const showListed = useEffectEvent(() => {
    if (listOf !== null) onViewChange(withChanged(view, pairs, listOf));
  });
  useEffect(() => {
    showListed();
  }, [pairs]);
}
