import { useEffect, useEffectEvent, useRef } from "react";
import type { ChoosingInWindow } from "@/components/chat-choices/use-choosing";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import {
  withChanged,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";

/**
 * Brings each chat into sight whose press has its end, where it stands then, and
 * lights the ones that were chosen. So it does, unlit, with an earlier choice
 * that the answer refuses, and with a chat whose list is open when another device
 * moves it.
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
  const atPress = useRef({ onTheWay, notChosen });
  const showEnd = useEffectEvent((pressed: ReadonlySet<string>) => {
    const { notChosen: saidBefore } = atPress.current;
    const refused = [...notChosen].flatMap(([chatId, word]) =>
      pressed.has(chatId) || saidBefore.get(chatId) === word ? [] : [chatId],
    );
    // The last one is scrolled to, and nobody looks for word of an earlier choice.
    onViewChange(
      [...pressed, ...refused].reduce(
        (held, chatId) =>
          withLight(
            withChanged(held, pairs, chatId),
            chatId,
            !notChosen.has(chatId),
          ),
        view,
      ),
    );
  });
  useEffect(() => {
    const { onTheWay: pressed } = atPress.current;
    if (onTheWay.size === 0 && pressed.size > 0) showEnd(pressed);
    if (onTheWay !== pressed) atPress.current = { onTheWay, notChosen };
  }, [onTheWay, notChosen]);
  const showListed = useEffectEvent(() => {
    if (listOf !== null) onViewChange(withChanged(view, pairs, listOf));
  });
  useEffect(() => {
    showListed();
  }, [pairs]);
}

function withLight(
  view: BeforeNowState,
  chatId: string,
  isChosen: boolean,
): BeforeNowState {
  if (isChosen) return { ...view, lit: { chatId, from: "before" } };
  return view.lit?.chatId === chatId ? { ...view, lit: null } : view;
}
