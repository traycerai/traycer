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
interface Handoff {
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

  take(
    source: object,
    startup: boolean,
    task: object | null,
    chat: string | null,
  ) {
    if (startup && this.first === null) this.first = source;
    const previous = this.outgoing;
    if (
      previous &&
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
  task: object | null,
  chat: string | null,
  eligible: boolean,
) {
  const launch = use(LaunchContext);
  const [source] = useState(() => ({}));
  const [position, setPosition] = useState<LaunchPosition | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // Strict Mode runs the same owner's layout effects twice.
  const retained = useRef<{ origin: LaunchPosition | null } | null>(null);
  useLayoutEffect(() => {
    if (!launch || !eligible) return;
    const claim = (retained.current ??= launch.take(source, start, task, chat));
    if (!claim) return;
    const node = box.current;
    if (claim.origin && !node) setPosition(claim.origin);
    if (node && claim.origin) continueArrival(node, claim.origin.epoch);
    return () => {
      const rect = node?.getBoundingClientRect();
      const point = rect
        ? {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            epoch: claim.origin?.epoch ?? arrivalEpoch(node),
          }
        : claim.origin;
      if (point) launch.offer({ source, position: point, task, chat });
    };
  }, [launch, eligible, start, task, chat, source]);
  useEffect(() => {
    if (!eligible) launch?.expire(source);
    return () => launch?.expire(source);
  }, [launch, source, eligible]);
  return { box, position: eligible ? position : null };
}

export function useLaunchBox(start: boolean) {
  return useHandoff(start, null, null, true).box;
}

export function useTaskLaunch(
  task: object | null,
  chat: string | null,
  active: boolean,
) {
  const [cancelled, cancel] = useState(!active);
  if (!active && !cancelled) cancel(true);
  return useHandoff(false, task, chat, !cancelled && task !== null).position;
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
