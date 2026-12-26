import { FOLDED_TASK_RAIL_WIDTH_REM } from "@/lib/layout/rail-content-width";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { LaunchPanel } from "@/lib/windows/types";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface LaunchPosition {
  readonly epoch: number | null;
  readonly x: number;
  readonly y: number;
}
interface TaskTarget {
  readonly epicId: string;
  readonly tabId: string;
}

interface Handoff {
  readonly target: string | null;
  readonly source: object;
  readonly position: LaunchPosition;
  readonly task: object | null;
  readonly chat: string | null;
}

// Only the first runtime fallback of this window can start a launch.
// Layout takes the outgoing mark. Passive cleanup closes that opportunity
// even if the very next synchronous commit opens a task from the list.
export class WindowLaunch {
  private first: object | null = null;
  private outgoing: Handoff | null = null;

  private readonly panel: LaunchPanel | null;
  constructor(panel: LaunchPanel | null | undefined) {
    this.panel = panel && !isMobileViewport() ? panel : null;
  }

  // Use the same saved layout on each boot surface. The task panel and
  // vertical tabs cap their widths independently at 50vw and 40vw.
  placeBootMark(node: HTMLElement) {
    const panel = this.panel;
    if (!panel) return;
    const place = () => {
      const half = (edge: "left" | "right", width: number, fraction: number) =>
        ((edge === "left" ? 1 : -1) *
          Math.min(width, window.innerWidth * fraction)) /
        2;
      if (isMobileViewport()) {
        node.style.translate = "";
        return;
      }
      const tabs = panel.strip
        ? half(panel.strip.side, panel.strip.width, 0.4)
        : 0;
      if (panel.folded) {
        // Let CSS resolve the same rem width as the folded column before
        // the column mounts. The saved expanded width no longer applies.
        const offset = FOLDED_TASK_RAIL_WIDTH_REM / 2;
        const left = panel.side === "left";
        node.style.translate =
          tabs === 0
            ? (left ? offset : -offset) + "rem"
            : `calc(${tabs}px ${left ? "+" : "-"} ${offset}rem)`;
        return;
      }
      const x = half(panel.side, panel.width, 0.5) + tabs;
      node.style.translate = x === 0 ? "" : x + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }

  take(
    source: object,
    startup: boolean,
    { target, task, chat }: Pick<Handoff, "target" | "task" | "chat">,
  ) {
    if (startup && this.first === null) this.first = source;
    const previous = this.outgoing;
    if (
      previous &&
      (previous.target === null || previous.target === target) &&
      (previous.task === null || previous.task === task) &&
      (previous.chat === null || previous.chat === chat)
    ) {
      this.outgoing = null;
      return { origin: previous.position };
    }
    return this.first === source ? { origin: null } : null;
  }

  offer(handoff: Handoff) {
    this.outgoing = handoff;
  }

  expire(source: object) {
    if (this.outgoing?.source === source) this.outgoing = null;
  }
}

export const LaunchContext = createContext<WindowLaunch | null>(null);

function useHandoff(
  start: boolean,
  destination: (TaskTarget & { readonly selections?: object }) | null,
  chat: string | null,
  eligible: boolean,
) {
  const task = destination?.selections ?? null;
  const target = destination
    ? JSON.stringify([destination.epicId, destination.tabId])
    : null;
  const launch = use(LaunchContext);
  const [source] = useState(() => ({}));
  const [position, setPosition] = useState<LaunchPosition | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // Strict Mode runs the same owner's layout effects twice.
  const retained = useRef<{ origin: LaunchPosition | null } | null>(null);
  useLayoutEffect(() => {
    if (!launch || !eligible) return;
    const claim =
      retained.current ?? launch.take(source, start, { target, task, chat });
    retained.current = claim;
    if (!claim) return;
    const node = box.current;
    if (claim.origin && !node) setPosition(claim.origin);
    const release = node && launch.placeBootMark(node);
    if (node && claim.origin) continueArrival(node, claim.origin.epoch);
    return () => {
      release?.();
      const rect = node?.getBoundingClientRect();
      const point = rect
        ? {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            epoch: claim.origin?.epoch ?? arrivalEpoch(node),
          }
        : claim.origin;
      if (point) launch.offer({ source, target, position: point, task, chat });
    };
  }, [launch, eligible, start, target, task, chat, source]);
  useEffect(() => {
    if (!eligible) launch?.expire(source);
    return () => launch?.expire(source);
  }, [launch, source, eligible]);
  return { box, position: eligible ? position : null };
}

export function useLaunchBox(start: boolean) {
  return useHandoff(start, null, null, true).box;
}

export function usePendingLaunch(target: TaskTarget | null) {
  return useHandoff(false, target, null, true).position;
}

export function useTaskLaunch(
  scope: (TaskTarget & { readonly selections: object }) | null,
  chat: string | null,
  active: boolean,
) {
  const [cancelled, cancel] = useState(!active);
  if (!active && !cancelled) cancel(true);
  return useHandoff(false, scope, chat, !cancelled && scope !== null).position;
}

// A slow render can hold the main thread while the compositor keeps
// animating. Copy the actual timeline origin, not the time React started
// rendering the replacement. Reduced motion has no animations.
function arrivalEpoch(node: HTMLElement | null) {
  if (!node || !node.getClientRects().length) return null;
  const start = node.getAnimations({ subtree: true })[0]?.startTime;
  return typeof start === "number" ? start - elapsed(node) : null;
}

function elapsed(node: HTMLElement) {
  return (
    Number.parseFloat(node.style.getPropertyValue("--brand-arrival-elapsed")) ||
    0
  );
}

function continueArrival(node: HTMLElement, epoch: number | null) {
  if (epoch === null) return;
  node.style.setProperty("--brand-arrival-elapsed", "0ms");
  for (const animation of node.getAnimations({ subtree: true })) {
    animation.startTime = epoch;
  }
}

// Keep the window position even as the task acquires a sidebar or a
// tab strip. Only move the mark if the pane edge would cut it off.
export function usePositionedMark(point: LaunchPosition) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const mark = box.current;
    const pane = mark?.parentElement;
    if (!mark || !pane) return;
    continueArrival(mark, point.epoch);
    mark.style.position = "absolute";
    mark.style.width = "max-content";
    const place = () => {
      const bounds = pane.getBoundingClientRect();
      const size = mark.getBoundingClientRect();
      const x = Math.max(
        0,
        Math.min(
          point.x - bounds.left - size.width / 2,
          bounds.width - size.width,
        ),
      );
      const y = Math.max(
        0,
        Math.min(
          point.y - bounds.top - size.height / 2,
          bounds.height - size.height,
        ),
      );
      mark.style.left = x + "px";
      mark.style.top = y + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pane);
    observer.observe(mark);
    return () => observer.disconnect();
  }, [point]);
  return box;
}
