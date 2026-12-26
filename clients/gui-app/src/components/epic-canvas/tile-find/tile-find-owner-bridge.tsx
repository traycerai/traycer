import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouterState } from "@tanstack/react-router";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useAppDialogStore } from "@/stores/dialogs/app-dialog-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  migrationModalRun,
  useMigrationRunStore,
} from "@/stores/migration/migration-run-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useTileFindStore } from "@/stores/tile-find";
import { resolveTileFindOwnerBlocker } from "@/components/epic-canvas/tile-find/tile-find-owner-blocker";
import { TILE_MODAL_SELECTOR } from "@/lib/canvas/tile-modal-dom";
import {
  openDialogSurfaces,
  subscribeDialogSurfaces,
} from "@/components/ui/dialog-surfaces";

export function TileFindOwnerBridge(): ReactNode {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const systemOverlayActive = useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search);
      return overlay.settingsOverlay || overlay.historyOverlay;
    },
  });
  const commandPaletteOpen = useCommandPaletteStore((state) => state.open);
  const appDialogActive = useAppDialogStore(
    (state) => state.activeDialog !== null,
  );
  const desktopDialogActive = useDesktopDialogStore(
    (state) => state.activeDialog !== null,
  );
  const notificationPopoverOpen = useNotificationsPopoverStore(
    (state) => state.open,
  );
  // The blocking modal is up whenever ANY host is migrating or has left an
  // unacknowledged failure - it is one modal over the whole app, so tile-find
  // yields to it the same way whichever machine raised it.
  const migrationDialogActive = useMigrationRunStore(
    (state) => migrationModalRun(state.runs) !== null || state.remoteRunning,
  );
  const domDialogActive = useBlockingDomDialogActive();
  const setOwnerBlocker = useTileFindStore((state) => state.setOwnerBlocker);

  const blocker = useMemo(
    () =>
      resolveTileFindOwnerBlocker({
        pathname,
        commandPaletteOpen,
        systemOverlayActive,
        appDialogActive,
        desktopDialogActive,
        migrationDialogActive,
        notificationPopoverOpen,
        domDialogActive,
      }),
    [
      appDialogActive,
      commandPaletteOpen,
      desktopDialogActive,
      domDialogActive,
      migrationDialogActive,
      notificationPopoverOpen,
      pathname,
      systemOverlayActive,
    ],
  );

  useEffect(() => {
    setOwnerBlocker(blocker);
  }, [blocker, setOwnerBlocker]);

  useEffect(
    () => () => {
      setOwnerBlocker(null);
    },
    [setOwnerBlocker],
  );

  return null;
}

function useBlockingDomDialogActive(): boolean {
  return useSyncExternalStore(
    subscribeDialogSurfaces,
    hasBlockingDomDialog,
    () => false,
  );
}

/**
 * An open `role="dialog"` outside a find scope; the native `<dialog>` is not
 * one, nor is the modal that holds a tile, whose find bar is the tile's.
 */
function hasBlockingDomDialog(): boolean {
  return openDialogSurfaces().some(
    (dialog) =>
      dialog.getAttribute("role") === "dialog" &&
      !dialog.matches(TILE_MODAL_SELECTOR) &&
      dialog.closest("[data-tile-find-scope]") === null,
  );
}
