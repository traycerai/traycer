import { useLayoutEffect, useRef, type ReactNode } from "react";
import { SIDE_STRIP_SLIDE_EASING } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { usePanelAnimationDuration } from "@/hooks/use-panel-animation-duration";
import {
  endTaskEntrance,
  useTaskEntrance,
  type SentBox,
  type TaskEntrance,
} from "@/stores/home/task-entrance";

const PANE_BRIGHTEN_MS = 140;
const COLUMN_ENTER_MS = 180;
const COLUMN_SLIDE_PX = 6;
const OUTLINE_LIFT_MS = 120;
const OUTLINE_LIFT_PX = 12;

/**
 * The entrance of a task the person has just sent, over the tab host's
 * surfaces: the chat area brightens, the task's column slides in and the
 * outline of the box they typed in lifts away. It plays once, only while that
 * task is in front, and holds nothing back: the task is drawn in full
 * underneath. A task that is not in front, or that arrives with motion off,
 * loses its entrance.
 */
export function TaskEntranceLayer(props: {
  readonly frontTabId: string | null;
}): ReactNode {
  const entrance = useTaskEntrance();
  const motionEnabled = usePanelAnimationDuration() > 0;
  const playing =
    entrance !== null && motionEnabled && entrance.tabId === props.frontTabId
      ? entrance
      : null;
  useLayoutEffect(() => {
    if (entrance !== null && playing === null) endTaskEntrance(entrance);
  }, [entrance, playing]);
  return playing === null ? null : (
    <TaskEntranceMotion key={playing.tabId} entrance={playing} />
  );
}

function TaskEntranceMotion(props: {
  readonly entrance: TaskEntrance;
}): ReactNode {
  const { entrance } = props;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const outlineRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const sheet = sheetRef.current;
    const outline = outlineRef.current;
    const task = document.querySelector<HTMLElement>(
      `[data-epic-surface="${CSS.escape(entrance.tabId)}"]`,
    );
    const pane = task?.querySelector<HTMLElement>("[data-epic-content-pane]");
    // jsdom has no Web Animations.
    if (
      layer === null ||
      sheet === null ||
      outline === null ||
      task === null ||
      !pane ||
      typeof layer.animate !== "function"
    ) {
      endTaskEntrance(entrance);
      return undefined;
    }
    const host = layer.getBoundingClientRect();
    const paneRect = pane.getBoundingClientRect();
    const column = task.querySelector<HTMLElement>("[data-epic-sidebar-panel]");
    const lift =
      column === null
        ? null
        : liftOutline(outline, host, task, entrance.sentBox);
    const parts = [
      brightenPane(sheet, host, paneRect),
      column === null ? null : enterColumn(column, paneRect),
      lift,
    ].filter((part) => part !== null);

    let current = true;
    void Promise.allSettled(parts.map((part) => part.finished)).then(() => {
      if (current) endTaskEntrance(entrance);
    });
    // The outline stands where the box was, which a resize makes untrue.
    const dropOutline = (): void => lift?.cancel();
    window.addEventListener("resize", dropOutline);
    return () => {
      current = false;
      window.removeEventListener("resize", dropOutline);
      for (const part of parts) part.cancel();
    };
  }, [entrance]);

  return (
    <div
      ref={layerRef}
      aria-hidden
      data-testid="task-entrance"
      className="task-ground-scope canvas-token-scope pointer-events-none absolute inset-0 z-50 overflow-clip"
    >
      {/* The chat is drawn in the hosted tile plane, whose records use their
          own opacity to hide and to hold paint. A sheet of the pane's ground
          at 35% looks as the pane at 65% does, and covers a chat that arrives
          while it fades. */}
      <div
        ref={sheetRef}
        data-testid="task-entrance-sheet"
        className="absolute bg-background opacity-0"
      />
      <div
        ref={outlineRef}
        data-testid="task-entrance-outline"
        className="absolute rounded-lg opacity-0 ring-1 ring-border ring-inset"
      />
    </div>
  );
}

/** Insets rather than a size: the sheet follows a pane the keyboard resizes. */
function brightenPane(
  sheet: HTMLElement,
  host: DOMRect,
  pane: DOMRect,
): Animation {
  sheet.style.left = `${pane.left - host.left}px`;
  sheet.style.right = `${host.right - pane.right}px`;
  sheet.style.top = `${pane.top - host.top}px`;
  sheet.style.bottom = `${host.bottom - pane.bottom}px`;
  return sheet.animate([{ opacity: 0.35 }, { opacity: 0 }], {
    duration: PANE_BRIGHTEN_MS,
    easing: SIDE_STRIP_SLIDE_EASING,
  });
}

/** `null` for a collapsed column, whose rail of icons stays still. */
function enterColumn(column: HTMLElement, pane: DOMRect): Animation | null {
  const box = column.getBoundingClientRect();
  if (box.width === 0) return null;
  const from = box.left < pane.left ? -COLUMN_SLIDE_PX : COLUMN_SLIDE_PX;
  return column.animate(
    [
      { opacity: 0, transform: `translateX(${from}px)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: COLUMN_ENTER_MS, easing: SIDE_STRIP_SLIDE_EASING },
  );
}

/** `null` unless the task stands exactly where the box's page did. */
function liftOutline(
  outline: HTMLElement,
  host: DOMRect,
  task: HTMLElement,
  sent: SentBox | null,
): Animation | null {
  if (sent === null) return null;
  const { box, surface } = sent;
  const now = task.closest("[data-surface-ref]")?.getBoundingClientRect();
  if (
    now === undefined ||
    now.left !== surface.left ||
    now.top !== surface.top ||
    now.width !== surface.width ||
    now.height !== surface.height
  )
    return null;
  outline.style.left = `${box.left - host.left}px`;
  outline.style.top = `${box.top - host.top}px`;
  outline.style.width = `${box.width}px`;
  outline.style.height = `${box.height}px`;
  return outline.animate(
    [
      { opacity: 0.25, transform: "none" },
      { opacity: 0, transform: `translateY(-${OUTLINE_LIFT_PX}px)` },
    ],
    { duration: OUTLINE_LIFT_MS, easing: SIDE_STRIP_SLIDE_EASING },
  );
}
