import { useCallback, useSyncExternalStore } from "react";
import { useRouter, type RouterHistory } from "@tanstack/react-router";
import {
  canStepBack,
  goBack,
  type HistoryNavRouter,
} from "@/lib/commands/actions";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { getHistoryController } from "@/lib/persistent-history";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const noop = (): void => undefined;

function isRouterHistory(value: unknown): value is RouterHistory {
  return (
    isRecord(value) &&
    typeof value.go === "function" &&
    typeof value.back === "function" &&
    typeof value.forward === "function" &&
    typeof value.canGoBack === "function" &&
    typeof value.subscribe === "function"
  );
}

/** `null` where no router is mounted, as in a surface rendered on its own. */
function isHistoryNavRouter(value: unknown): value is HistoryNavRouter {
  return isRecord(value) && isRouterHistory(value.history);
}

/**
 * The app's own history back step (`goBack(router)`), or `null` when
 * {@link canStepBack} has nowhere to land — the exact same check and step
 * `useSystemBack` runs when nothing claims the phone's back gesture.
 */
export function useHistoryBackStep(enabled: boolean): (() => void) | null {
  // The same router `useSystemBack` steps with.
  const rawRouter: unknown = useRouter({ warn: false });
  const navRouter = isHistoryNavRouter(rawRouter) ? rawRouter : null;
  const controller =
    navRouter === null ? null : getHistoryController(navRouter.history);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!enabled || navRouter === null) return noop;
      if (controller === null) return navRouter.history.subscribe(onChange);
      const unsubscribeController = controller.subscribe(onChange);
      const unsubscribeCanvas = useEpicCanvasStore.subscribe(onChange);
      return () => {
        unsubscribeController();
        unsubscribeCanvas();
      };
    },
    [controller, enabled, navRouter],
  );

  const getSnapshot = useCallback(
    (): boolean => enabled && navRouter !== null && canStepBack(navRouter),
    [enabled, navRouter],
  );

  const available = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const stepBack = useCallback(() => {
    if (enabled && navRouter !== null && canStepBack(navRouter)) {
      goBack(navRouter);
    }
  }, [enabled, navRouter]);

  return available ? stepBack : null;
}
