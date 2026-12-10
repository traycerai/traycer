import { useCallback, useEffect, useEffectEvent, useState } from "react";
import {
  type MemoryPressureLevel,
  useMemoryPressureStore,
} from "@/stores/memory-pressure-store";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/** How far a canvas has stepped back from memory pressure. */
export interface CanvasMemorySteps {
  /**
   * Drawn as a card until tapped, for as long as the canvas stays open:
   * nothing restarts by itself, so memory freed under pressure stays free.
   */
  readonly paused: ReadonlySet<string>;
  /**
   * After a rise in pressure this canvas saw, the only boards that may be
   * live until it is back to normal, so no board starts while iOS is still
   * short of memory; null otherwise.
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
 * The boards the canvas would have live, less those it has stepped back.
 * `onScreen` is nearest the centre of the view first. `shown` are the boards
 * the person asked for (in full screen, playing, tapped from a paused card),
 * live whatever the level. A canvas opened while pressure was already up has
 * seen no rise yet, so it keeps to the boards on screen, and at critical to
 * the one nearest the centre.
 */
export function withoutSteppedBack(
  desired: ReadonlySet<string>,
  {
    steps,
    level,
    onScreen,
    shown,
  }: {
    readonly steps: CanvasMemorySteps;
    readonly level: MemoryPressureLevel;
    readonly onScreen: readonly string[];
    readonly shown: readonly (string | null)[];
  },
): ReadonlySet<string> {
  const allowed = (path: string): boolean => {
    if (steps.paused.has(path)) return false;
    if (steps.holding !== null) return steps.holding.has(path);
    if (shown.includes(path)) return true;
    if (level === "critical") return path === onScreen.at(0);
    return (
      !(level === "warning" || steps.onScreenOnly) || onScreen.includes(path)
    );
  };
  return new Set([...desired].filter(allowed));
}

/**
 * Warning: the boards off screen go, those on screen stay. Critical: only the
 * one nearest the centre of the view stays; the others on screen pause.
 * Normal: boards on screen may start again; nothing paused or unloaded
 * restarts by itself. A hidden canvas has nothing on screen, so it lets every
 * board go.
 */
function nextSteps(
  current: CanvasMemorySteps,
  level: MemoryPressureLevel,
  liveBoards: ReadonlySet<string>,
  onScreen: readonly string[],
): CanvasMemorySteps {
  if (level === "normal")
    return current.holding === null ? current : { ...current, holding: null };
  const liveOnScreen = onScreen.filter((path) => liveBoards.has(path));
  if (level === "warning")
    return { ...current, holding: new Set(liveOnScreen), onScreenOnly: true };
  return {
    paused: new Set([...current.paused, ...liveOnScreen.slice(1)]),
    holding: new Set(liveOnScreen.slice(0, 1)),
    onScreenOnly: true,
  };
}

/**
 * This canvas's steps, starting from the boards it had live when the page's
 * previous process ended (read before the app first rendered, so none of
 * them loads first) and from the pressure the app is under.
 */
export function useCanvasMemorySteps(artifactId: string): {
  readonly steps: CanvasMemorySteps;
  readonly step: (
    level: MemoryPressureLevel,
    liveBoards: ReadonlySet<string>,
    onScreen: readonly string[],
  ) => void;
  readonly resume: (path: string) => void;
} {
  const host = useRunnerHostOrNull();
  const [steps, setSteps] = useState<CanvasMemorySteps>(() => {
    const recovered = host?.canvasBoardsBeforePageEnded(artifactId) ?? [];
    return {
      paused: new Set(recovered),
      holding: null,
      onScreenOnly:
        recovered.length > 0 ||
        useMemoryPressureStore.getState().level !== "normal",
    };
  });
  // Only once the canvas has shown them paused: one that never mounted leaves
  // them for the next.
  useEffect(() => {
    host?.clearCanvasBoardsBeforePageEnded(artifactId);
  }, [host, artifactId]);
  const step = useCallback(
    (
      level: MemoryPressureLevel,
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

/**
 * Calls `onNotice` with the level of each notice the app gets, a repeat of
 * the same level included: each is a fresh step.
 */
export function useMemoryPressureNotice(
  onNotice: (level: MemoryPressureLevel) => void,
): void {
  const noticed = useEffectEvent(onNotice);
  useEffect(
    () =>
      useMemoryPressureStore.subscribe((state, previous) => {
        if (state.notice !== previous.notice) noticed(state.level);
      }),
    [],
  );
}

/**
 * Tells the app which boards of this canvas are live while it is on screen,
 * so it can say so to the page that reloads if this one's process ends.
 */
export function useRememberShownCanvas(
  artifactId: string,
  liveBoards: ReadonlySet<string>,
  visible: boolean,
): void {
  const host = useRunnerHostOrNull();
  const boards = [...liveBoards].sort().join("\n");
  useEffect(() => {
    if (host === null || !visible) return;
    host.rememberShownCanvas({
      artifactId,
      liveBoards: boards === "" ? [] : boards.split("\n"),
    });
    return () => host.forgetShownCanvas(artifactId);
  }, [host, visible, artifactId, boards]);
}
