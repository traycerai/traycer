import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import {
  useNewChatPrestart,
  useNewChatPrestartSlot,
  type NewChatPrestartDraft,
  type NewChatPrestartSlotState,
} from "@/lib/epics/new-chat-prestart";

export function mountPrestartComposer(initial: NewChatPrestartDraft) {
  function Harness(props: {
    readonly draft: NewChatPrestartDraft;
    readonly onSlot: (state: NewChatPrestartSlotState) => void;
  }) {
    const { draft, onSlot } = props;
    const state = useNewChatPrestartSlot();
    const connection = useNewChatPrestart(state, draft);
    useEffect(() => {
      onSlot(state);
    }, [onSlot, state]);
    return connection;
  }

  let slotState: NewChatPrestartSlotState | null = null;
  const onSlot = (state: NewChatPrestartSlotState): void => {
    slotState = state;
  };
  const view = render(<Harness draft={initial} onSlot={onSlot} />);
  return {
    edit: () => {
      if (slotState === null) throw new Error("composer not mounted");
      const { slot } = slotState;
      act(() => {
        slot.noteEdit();
      });
    },
    isEdited: () => slotState?.slot.edited() ?? false,
    update: (draft: NewChatPrestartDraft) => {
      view.rerender(<Harness draft={draft} onSlot={onSlot} />);
    },
    unmount: () => {
      view.unmount();
    },
  };
}
