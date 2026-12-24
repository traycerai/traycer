import type { ReactNode, RefObject } from "react";
import { useRowMenuPress } from "@/components/epic-canvas/sidebar/use-row-menu-press";

/** A row's menu, as the row's container opens it. */
export interface SwitcherRowMenuHandle {
  /** `byTouch`: the row's focus ring stays off when the menu gives focus back. */
  readonly open: (byTouch: boolean) => void;
}

/**
 * A switcher row whose long press opens its "…" menu, on a touch device: the
 * task drawer's rows' hold (`useRowMenuPress`), for one finger only, so two
 * held rows never open two menus. `menuRef` is the `pressHandle` of the row's
 * actions; a row with no actions leaves it empty and a hold does nothing.
 * `null` where the row draws its "…" instead: the container then listens to
 * nothing.
 */
export function SwitcherRowMenuPress(props: {
  readonly menuRef: RefObject<SwitcherRowMenuHandle | null> | null;
  readonly children: ReactNode;
}) {
  const { menuRef, children } = props;
  const press = useRowMenuPress({
    disabled: menuRef === null,
    oneFingerOnly: true,
    onPress: ({ pointerType }) => {
      const menu = menuRef?.current ?? null;
      if (menu === null) return false;
      menu.open(pointerType === "touch" || pointerType === "pen");
      return true;
    },
  });
  return (
    <div
      className="relative min-w-0 rounded-md has-[[data-row-press-trigger=ring]:focus-visible]:ring-2 has-[[data-row-press-trigger=ring]:focus-visible]:ring-ring has-[[data-row-press-trigger=ring]:focus-visible]:ring-inset pointer-coarse:touch-chrome"
      {...press}
    >
      {children}
    </div>
  );
}
