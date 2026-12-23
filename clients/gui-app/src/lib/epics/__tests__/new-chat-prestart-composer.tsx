import { act, render } from "@testing-library/react";
import { useEffect, type ComponentType, type ReactNode } from "react";
import {
  useNewChatPrestart,
  useNewChatPrestartSlot,
  type NewChatPrestartDraft,
  type NewChatPrestartSlotState,
} from "@/lib/epics/new-chat-prestart";

type Surround = ComponentType<{ readonly children: ReactNode }>;

/** A composer with no providers around it. */
export function mountPrestartComposer(initial: NewChatPrestartDraft) {
  return mountPrestartComposerIn(initial, ({ children }) => children);
}

/** A composer rendered inside `Surround`, e.g. the stream context the app provides. */
export function mountPrestartComposerIn(
  initial: NewChatPrestartDraft,
  Surround: Surround,
) {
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
  const view = render(
    <Surround>
      <Harness draft={initial} onSlot={onSlot} />
    </Surround>,
  );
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
      view.rerender(
        <Surround>
          <Harness draft={draft} onSlot={onSlot} />
        </Surround>,
      );
    },
    unmount: () => {
      view.unmount();
    },
  };
}
