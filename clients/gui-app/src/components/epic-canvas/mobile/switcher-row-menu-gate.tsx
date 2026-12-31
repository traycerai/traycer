import {
  useImperativeHandle,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { UndrawnRowMenuTrigger } from "@/components/epic-canvas/sidebar/undrawn-row-menu-trigger";
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { useUndrawnRowMenuTrigger } from "@/components/epic-canvas/sidebar/use-undrawn-row-menu-trigger";

/** The menu root a gate's body mounts around the gate's own trigger. */
export interface SwitcherRowMenu {
  readonly trigger: ReactElement;
  /** The trigger's element, which a dialog the menu opens gives focus back to. */
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * The "…" alone until it is pressed. The body behind it is a menu root, its
 * dialogs and every mutation hook a row might need, and a list draws one of
 * these per row: on a task with a thousand artifacts that is what the switcher
 * spent most of its seconds mounting. The sidebar's first-use mount hook opens
 * the body on the press itself and replays a keyboard open on the mounted
 * trigger, so the first press behaves as the trigger would have, focus on the
 * first item included.
 *
 * With `pressHandle` the row's own long press opens the menu
 * (`SwitcherRowMenuPress`), through that handle, and the same trigger stays in
 * the row undrawn (`UndrawnRowMenuTrigger`). `null` draws the "…".
 */
export interface SwitcherRowMenuGateProps {
  readonly nodeId: string;
  readonly name: string;
  readonly pressHandle: Ref<SwitcherRowMenuHandle> | null;
  readonly progress?: ReactNode;
  readonly children: (menu: SwitcherRowMenu) => ReactNode;
}

export function SwitcherRowMenuGate(
  props: SwitcherRowMenuGateProps,
): ReactNode {
  const {
    mounted,
    open,
    setOpen,
    openMenu,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(false);
  const { openedByTouch, undrawnProps } = useUndrawnRowMenuTrigger({
    open,
    openMenu,
    onKeyDown,
  });
  useImperativeHandle(props.pressHandle, () => ({
    open: (byTouch) => {
      openedByTouch(byTouch);
      openMenu();
    },
  }));
  const triggerProps = {
    ref: triggerRef,
    ...triggerIdProps,
    "aria-label": `Actions for ${props.name}`,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "data-state": open ? "open" : "closed",
    "data-slot": "dropdown-menu-trigger",
    "data-testid": `switcher-more-${props.nodeId}`,
    onPointerDown,
  };
  const progress = props.progress ?? null;
  const trigger =
    props.pressHandle === null ? (
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        className="shrink-0"
        {...triggerProps}
        aria-busy={progress !== null || undefined}
        onKeyDown={onKeyDown}
        onClick={onClick}
      >
        {progress ?? <MoreHorizontal className="size-4" />}
      </Button>
    ) : (
      <UndrawnRowMenuTrigger
        {...triggerProps}
        {...undrawnProps}
        aria-busy={progress !== null || undefined}
      />
    );
  const content = mounted
    ? props.children({
        trigger,
        triggerRef,
        open,
        onOpenChange: setOpen,
      })
    : trigger;
  return (
    <>
      {content}
      {progress !== null && props.pressHandle !== null ? (
        <span className="flex size-7 shrink-0 items-center justify-center">
          {progress}
        </span>
      ) : null}
    </>
  );
}
