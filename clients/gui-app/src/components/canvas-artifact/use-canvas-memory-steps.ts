import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type {
  IRunnerHost,
  ShownCanvas,
} from "@traycer-clients/shared/platform/runner-host";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * The phone's memory pressure, raised on the app's page by the iOS shell
 * (`CrashReporting.observeMemoryPressure`). iOS ends the page's process past
 * the memory it may use, which reloads the app and loses what the person was
 * doing.
 */
const MEMORY_PRESSURE_EVENT = "traycerMemoryPressure";

type PressureLevel = "normal" | "warning" | "critical";

/** How far a canvas has stepped back from memory pressure. */
export interface CanvasMemorySteps {
  /**
   * Drawn as a card until tapped, for as long as the canvas stays open:
   * nothing restarts by itself, so memory freed under pressure stays free.
   */
  readonly paused: ReadonlySet<string>;
  /**
   * Until pressure is back to normal, the only boards that may be live, so no
   * board starts while iOS is still short of memory; null once it is.
   */
  readonly holding: ReadonlySet<string> | null;
  /**
   * Once pressure has risen, or the page's process has ended, only boards on
   * screen load, never ones ahead of a pan, for as long as the canvas stays
   * open: what was unloaded off screen does not come back by itself.
   */
  readonly onScreenOnly: boolean;
}

/**
 * The boards the canvas would have live, less those it has stepped back. The
 * board in full screen or playing is on screen whatever the canvas's view.
 */
export function withoutSteppedBack(
  desired: ReadonlySet<string>,
  steps: CanvasMemorySteps,
  onScreen: ReadonlySet<string>,
  shown: readonly (string | null)[],
): ReadonlySet<string> {
  return new Set(
    [...desired].filter(
      (path) =>
        !steps.paused.has(path) &&
        (steps.holding === null
          ? !steps.onScreenOnly || onScreen.has(path) || shown.includes(path)
          : steps.holding.has(path)),
    ),
  );
}

function pressureLevel(event: Event): PressureLevel | null {
  const level: unknown = Reflect.get(event, "level");
  return level === "normal" || level === "warning" || level === "critical"
    ? level
    : null;
}

/**
 * Warning: the boards off screen go, those on screen stay. Critical: only the
 * one nearest the centre of the view stays; the others on screen pause.
 * Normal: boards on screen may start again; nothing paused or unloaded
 * restarts by itself.
 */
function nextSteps(
  current: CanvasMemorySteps,
  level: PressureLevel,
  liveBoards: ReadonlySet<string>,
  onScreen: readonly string[],
): CanvasMemorySteps {
  if (level === "normal")
    return current.holding === null ? current : { ...current, holding: null };
  const liveOnScreen = onScreen.filter((path) => liveBoards.has(path));
  if (level === "warning")
    return current.holding === null
      ? { ...current, holding: new Set(liveOnScreen), onScreenOnly: true }
      : current;
  return {
    paused: new Set([...current.paused, ...liveOnScreen.slice(1)]),
    holding: new Set(liveOnScreen.slice(0, 1)),
    onScreenOnly: true,
  };
}

let canvasBeforePageEnded: Promise<ShownCanvas | null> | null = null;

/**
 * The boards this canvas had live when the page's process last ended, once.
 * Loading them all again could end it again, so they come back paused.
 */
function boardsBeforePageEnded(
  host: IRunnerHost | null,
  artifactId: string,
): Promise<readonly string[]> {
  canvasBeforePageEnded ??=
    host?.takeCanvasBeforePageEnded() ?? Promise.resolve(null);
  return canvasBeforePageEnded.then((canvas) => {
    if (canvas?.artifactId !== artifactId) return [];
    canvasBeforePageEnded = Promise.resolve(null);
    return canvas.liveBoards;
  });
}

export function useCanvasMemorySteps(artifactId: string): {
  readonly steps: CanvasMemorySteps;
  readonly step: (
    level: PressureLevel,
    liveBoards: ReadonlySet<string>,
    onScreen: readonly string[],
  ) => void;
  readonly resume: (path: string) => void;
} {
  const host = useRunnerHostOrNull();
  const [steps, setSteps] = useState<CanvasMemorySteps>({
    paused: new Set(),
    holding: null,
    onScreenOnly: false,
  });
  useEffect(() => {
    let mounted = true;
    void boardsBeforePageEnded(host, artifactId).then((boards) => {
      if (mounted && boards.length > 0)
        setSteps((current) => ({
          ...current,
          paused: new Set([...current.paused, ...boards]),
          onScreenOnly: true,
        }));
    });
    return () => {
      mounted = false;
    };
  }, [host, artifactId]);
  const step = useCallback(
    (
      level: PressureLevel,
      liveBoards: ReadonlySet<string>,
      onScreen: readonly string[],
    ) => setSteps((current) => nextSteps(current, level, liveBoards, onScreen)),
    [],
  );
  // A board the person shows (a tap on its card, Play, full screen) is theirs
  // to ask for, so it may start even while pressure has not eased.
  const resume = useCallback(
    (path: string) =>
      setSteps((current) => {
        if (!current.paused.has(path) && current.holding === null)
          return current;
        const paused = new Set(current.paused);
        paused.delete(path);
        return {
          ...current,
          paused,
          holding:
            current.holding === null
              ? null
              : new Set([...current.holding, path]),
        };
      }),
    [],
  );
  return { steps, step, resume };
}

/** Calls `onLevel` with each memory pressure level the app raises. */
export function useMemoryPressure(
  onLevel: (level: PressureLevel) => void,
): void {
  const level = useEffectEvent(onLevel);
  useEffect(() => {
    const listener = (event: Event): void => {
      const raised = pressureLevel(event);
      if (raised !== null) level(raised);
    };
    window.addEventListener(MEMORY_PRESSURE_EVENT, listener);
    return () => window.removeEventListener(MEMORY_PRESSURE_EVENT, listener);
  }, []);
}

/**
 * Tells the app which canvas is on screen and which of its boards are live,
 * so it can say so to the page that reloads if this one's process ends.
 */
export function useRememberShownCanvas(
  artifactId: string,
  liveBoards: ReadonlySet<string>,
): void {
  const host = useRunnerHostOrNull();
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const visible = paneVisible && tabSelected;
  const boards = [...liveBoards].sort().join("\n");
  useEffect(() => {
    if (host === null || !visible) return;
    host.rememberShownCanvas({
      artifactId,
      liveBoards: boards === "" ? [] : boards.split("\n"),
    });
    return () => host.rememberShownCanvas(null);
  }, [host, visible, artifactId, boards]);
}
