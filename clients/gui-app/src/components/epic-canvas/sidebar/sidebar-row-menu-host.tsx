import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { RowMenuOpenContext } from "@/components/epic-canvas/sidebar/row-menu-open-context";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useOverlayAnchorHold } from "@/components/ui/overlay-anchor-hold";
import { useRowMenuPress } from "@/components/epic-canvas/sidebar/use-row-menu-press";
import { cn } from "@/lib/utils";

/**
 * A list row's container that opens the row's context menu, for the sidebar's
 * trees and the task panel's rows alike.
 *
 * The row's context menu mounts on first use, WITHOUT touching the row: the
 * row element is never wrapped, so it is never re-created, and everything that
 * holds it - focus, drag-and-drop, hover state, ids - is unaffected. Radix
 * places a context menu at the pointer, not at its trigger, so its trigger is
 * a hidden proxy in a portal, and the row forwards the gestures that ask for
 * its menu (`useRowMenuPress`) to the proxy. A finger's long press opens the
 * row's "…" menu instead, where the row has one (`openRowMenu`); a pen's
 * stays at the pen.
 *
 * `pressOpensMenu` is a touch device's row, which draws no "…"
 * (`SidebarRowMoreMenu`'s `drawn`): the hold is one finger's, so two held rows
 * never open two menus, and the row draws the focus of its undrawn trigger, as
 * an outline, which a selected row's own fill does not cover.
 */
export function SidebarRowMenuHost(props: {
  readonly children: ReactNode;
  readonly contextMenu: ReactNode | null;
  readonly className: string;
  readonly pressOpensMenu: boolean;
  /** The container's ref, for a caller that registers it (a drop target). */
  readonly containerRef: ((element: HTMLDivElement | null) => void) | null;
  readonly testId: string | undefined;
}) {
  const { children, contextMenu, containerRef, testId, pressOpensMenu } = props;
  const [menuMounted, setMenuMounted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Losing the menu unmounts the root, open or not; nothing else would close
  // the row's `data-state`.
  if (contextMenu === null && menuOpen) setMenuOpen(false);
  useOverlayAnchorHold(menuOpen);
  const proxyRef = useRef<HTMLSpanElement | null>(null);
  const pendingPointRef = useRef<{
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const forwardToProxy = (x: number, y: number): void => {
    proxyRef.current?.dispatchEvent(
      new window.MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: x,
        clientY: y,
      }),
    );
  };
  useLayoutEffect(() => {
    if (!menuMounted || pendingPointRef.current === null) return;
    const point = pendingPointRef.current;
    pendingPointRef.current = null;
    forwardToProxy(point.x, point.y);
  }, [menuMounted]);
  const openAt = (x: number, y: number): void => {
    if (menuMounted) {
      forwardToProxy(x, y);
      return;
    }
    pendingPointRef.current = { x, y };
    setMenuMounted(true);
  };
  const press = useRowMenuPress({
    disabled: contextMenu === null,
    oneFingerOnly: pressOpensMenu,
    onPress: ({ row, pointerType, x, y }) => {
      if (pointerType === "touch" && openRowMenu(row)) return true;
      openAt(x, y);
      return true;
    },
  });
  const handleContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === proxyRef.current) {
      // The forwarded event: Radix has handled it on the proxy.
      event.stopPropagation();
      return;
    }
    press.onContextMenu(event);
  };
  return (
    <div
      ref={containerRef}
      data-slot="context-menu-trigger"
      data-state={menuOpen ? "open" : "closed"}
      data-testid={testId}
      {...(contextMenu === null ? { "data-disabled": "" } : {})}
      {...press}
      onContextMenu={handleContextMenu}
      className={cn(
        props.className,
        pressOpensMenu &&
          "touch-chrome outline-ring has-[[data-row-press-trigger=ring]:focus-visible]:outline-2 has-[[data-row-press-trigger=ring]:focus-visible]:-outline-offset-2",
      )}
    >
      {children}
      {menuMounted && contextMenu !== null
        ? createPortal(
            <ContextMenu onOpenChange={setMenuOpen}>
              <ContextMenuTrigger asChild>
                <span ref={proxyRef} hidden />
              </ContextMenuTrigger>
              <RowMenuOpenContext.Provider value={menuOpen}>
                {contextMenu}
              </RowMenuOpenContext.Provider>
            </ContextMenu>,
            document.body,
          )
        : null}
    </div>
  );
}

/**
 * A finger's menu is the row's "…" menu, opened as a tap on the "…" opens it:
 * the same entries, under the "…", moved sideways to stay on screen. The menu
 * at the finger opens beside its point, and on a phone's row the widest one
 * fits on neither side of it. False where the row has no "…", drawn or not.
 *
 * Opening is idempotent: Android's own `contextmenu` can arrive after the
 * long-press timer opened the menu, and the trigger's pointerdown toggles.
 */
function openRowMenu(row: HTMLElement): boolean {
  const trigger = row.querySelector<HTMLButtonElement>(
    "[data-row-menu-trigger]",
  );
  if (trigger === null) return false;
  if (trigger.getAttribute("aria-expanded") === "true") return true;
  // Radix opens a dropdown on a primary pointerdown on its trigger.
  trigger.dispatchEvent(
    new window.MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
  return true;
}
