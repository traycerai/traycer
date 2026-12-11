import { useCallback } from "react";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useEpicDeleteInFlightReader } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { openEpicFromList as openEpicFromCommand } from "@/lib/commands/actions/open-epic-from-list";
import {
  activateTabIntent,
  openPhaseMigrationIntent,
  type TabNavigationOptions,
} from "@/lib/tab-navigation";
import { getHistoryController } from "@/lib/persistent-history";
import type { AppRouter } from "@/router";
import { canPopOverlayEntry } from "@/stores/tabs/use-system-tab-modal";

export interface HistoryOpenItemArgs {
  /**
   * The History modal's standalone close for entries that cannot be dismissed
   * by the destination's history write.
   */
  readonly onSelectEpic: ((epicId: string) => void) | null;
  /**
   * Replaces normal navigation when the list is embedded in a destination
   * picker. The complete item is provided so callers can preserve the distinct
   * Epic and legacy Phase activation paths.
   */
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
}

/**
 * What "open this task" means, for every list that renders history rows.
 *
 * Shared because the two activation paths are not interchangeable and the
 * difference is invisible at the call site. A Phase can only be opened through
 * its migration route, which a plain canvas tab cannot carry, so it goes
 * through the canonical activation boundary that snapshots first and restores
 * the prior tab if the navigation is rejected. An Epic goes through the command
 * action, which threads the row's title into tab creation so a cold-open canvas
 * skeleton renders the real title rather than "Untitled task".
 *
 * A task whose deletion is still in flight does not open from any list: the
 * open raced the host's delete. Its row shows the delete in progress instead.
 */
export function useHistoryOpenItem(
  args: HistoryOpenItemArgs,
): (item: HistoryItem) => void {
  const { onSelectEpic, onOpenItem } = args;
  const navigate = useNavigate();
  const router = useRouter({ warn: false }) as AppRouter | null;
  const history = router?.history;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isEpicDeleteInFlight = useEpicDeleteInFlightReader();
  return useCallback(
    (item: HistoryItem) => {
      if (isEpicDeleteInFlight(item.epicId)) return;
      if (onOpenItem !== null) {
        onOpenItem(item);
        return;
      }
      if (item.taskType === "phase") {
        onSelectEpic?.(item.epicId);
        activateTabIntent(
          navigate,
          openPhaseMigrationIntent({
            phaseId: item.epicId,
            name: item.title,
            focus: {
              focusedAt: undefined,
              focusArtifactId: undefined,
              focusAgentPublicId: undefined,
              focusThreadId: undefined,
              migrationSource: "phase",
            },
          }),
          undefined,
        );
        return;
      }
      const historyController =
        history !== undefined &&
        onSelectEpic !== null &&
        new URLSearchParams(history.location.search).get("historyOverlay") ===
          "true" &&
        canPopOverlayEntry(history)
          ? getHistoryController(history)
          : null;
      const historyOverlayBack =
        historyController?.captureOverlayBack() ?? null;
      let navigation: TabNavigationOptions | undefined;
      if (historyOverlayBack === null) {
        onSelectEpic?.(item.epicId);
      } else {
        const overlayStillCurrent = (): boolean =>
          history?.location.state.__TSR_key === historyOverlayBack.overlayKey;
        const closeCurrentOverlay = (): void => {
          if (overlayStillCurrent()) onSelectEpic?.(item.epicId);
        };
        navigation = {
          prepareHistoryOverlayBack: () => {
            if (!overlayStillCurrent()) return undefined;
            // A queued click can outlive the no-blockers proof.
            // Close before the tab activation so a new blocker sees
            // the backing route as the source of its navigation.
            if ((historyController?.captureOverlayBack() ?? null) === null) {
              closeCurrentOverlay();
              return undefined;
            }
            return historyOverlayBack;
          },
          onRejected: closeCurrentOverlay,
        };
      }
      openEpicFromCommand(navigate, item.epicId, pathname, {
        title: item.title,
        source: "direct_ui",
        ...(navigation === undefined ? {} : { navigation }),
      });
    },
    [
      history,
      isEpicDeleteInFlight,
      navigate,
      onOpenItem,
      onSelectEpic,
      pathname,
    ],
  );
}
