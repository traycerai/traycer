import { useCallback, useRef, useState } from "react";

const TWO_COLUMN_MENU_MIN_AVAILABLE_PX = 520;

/**
 * The detail a view menu draws in place of its rows, and whether its rows open
 * their details that way: they do when the room beside the trigger, measured
 * each time the menu opens, does not fit a second column.
 */
export function useViewMenuDetail<TDetail extends string>() {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [drillIn, setDrillIn] = useState(false);
  const [detail, setDetail] = useState<TDetail | null>(null);
  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      setDetail(null);
      return;
    }
    const triggerRight = triggerRef.current?.getBoundingClientRect().right ?? 0;
    setDrillIn(
      window.innerWidth - triggerRight < TWO_COLUMN_MENU_MIN_AVAILABLE_PX,
    );
  }, []);
  return { triggerRef, drillIn, detail, setDetail, handleOpenChange };
}
