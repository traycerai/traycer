import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import type { Detents, SheetScreen } from "./navigator";
import { dismissSheet, presentSheet, updateScreen } from "./stack";

/**
 * The system bottom sheet as an element: it is open while it is mounted.
 *
 * The children draw in the app's sheet layer. They see the app's contexts, and
 * not a context the calling screen provides. Inside, `useNavigator().push` adds
 * a second level and `useBar` sets the bar's buttons. A sheet opened by an
 * event, with nothing to keep in step with its opener, is simpler as
 * `useNavigator().present`.
 */
export function Sheet({
  title,
  detents,
  bare,
  locked,
  onClose,
  children,
}: {
  title: string;
  detents: Detents;
  bare?: boolean;
  locked?: boolean;
  /** The person closed it. Unmount the element here. */
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useRef<string | null>(null);
  const close = useRef(onClose);
  const sheet: SheetScreen = {
    title,
    detents,
    bare,
    locked,
    render: () => children,
    onClose: () => {
      id.current = null;
      close.current();
    },
  };
  const latest = useRef(sheet);
  useLayoutEffect(() => {
    close.current = onClose;
    latest.current = sheet;
    if (id.current) updateScreen(id.current, sheet);
  });
  useEffect(() => {
    id.current = presentSheet(latest.current);
    return () => {
      const open = id.current;
      id.current = null;
      if (open) {
        close.current = () => undefined;
        dismissSheet(open);
      }
    };
  }, []);
  return null;
}
