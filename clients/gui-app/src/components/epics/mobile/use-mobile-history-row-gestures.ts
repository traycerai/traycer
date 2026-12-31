import type { PointerEvent } from "react";
import {
  useRowSwipeTray,
  type RowSwipeTray,
} from "@/components/epics/mobile/use-row-swipe-tray";
import { useLongPress } from "@/hooks/ui/use-long-press";

type PointerHandler = (event: PointerEvent<HTMLElement>) => void;

export interface MobileHistoryRowGestures {
  readonly swipe: RowSwipeTray;
  /** For the element that takes the row's touches. */
  readonly handlers: {
    readonly onPointerDown: PointerHandler;
    readonly onPointerMove: PointerHandler;
    readonly onPointerUp: PointerHandler;
    readonly onPointerCancel: PointerHandler;
  };
}

/**
 * The row's hold and swipe, fed by the same touches. They cancel each other
 * rather than vote: the swipe cancels a pending hold the moment it declares an
 * axis, and swallows the click the browser synthesises after it.
 */
export function useMobileHistoryRowGestures(options: {
  /** False for a row nobody may select: the hold would pick nothing. */
  readonly canHold: boolean;
  readonly isRenaming: boolean;
  readonly actionCount: number;
  readonly isTrayOpen: boolean;
  readonly onTrayOpenChange: (open: boolean) => void;
  readonly onHold: () => void;
}): MobileHistoryRowGestures {
  const { isRenaming, actionCount, onTrayOpenChange, onHold } = options;
  const longPress = useLongPress({
    disabled: isRenaming || !options.canHold,
    acceptsMouse: false,
    acceptsPen: false,
    onLongPress: () => {
      onTrayOpenChange(false);
      onHold();
    },
  });
  const swipe = useRowSwipeTray({
    actionCount,
    isOpen: options.isTrayOpen,
    onOpenChange: onTrayOpenChange,
    disabled: isRenaming || actionCount === 0,
    onDragStart: longPress.cancel,
  });
  return {
    swipe,
    handlers: {
      onPointerDown: (event) => {
        longPress.handlers.onPointerDown(event);
        swipe.handlers.onPointerDown(event);
      },
      onPointerMove: (event) => {
        longPress.handlers.onPointerMove(event);
        swipe.handlers.onPointerMove(event);
      },
      onPointerUp: (event) => {
        longPress.handlers.onPointerUp(event);
        swipe.handlers.onPointerUp(event);
      },
      onPointerCancel: (event) => {
        longPress.handlers.onPointerCancel(event);
        swipe.handlers.onPointerCancel(event);
      },
    },
  };
}
