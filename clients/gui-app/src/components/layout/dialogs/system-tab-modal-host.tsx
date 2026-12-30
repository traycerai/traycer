import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { useEffect, useMemo, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { SoundtrackPlaybackControls } from "@/components/soundtrack/soundtrack-playback-controls";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import "@/components/home/home-touch-targets.css";
import {
  useSystemModalPromotion,
  useSystemTabModalController,
  useSystemTabModalRefreshGuard,
  useSystemPageBecomesModal,
  type SystemModalActive,
} from "@/stores/tabs/use-system-tab-modal";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import { useDefaultHostGateOpen } from "@/components/layout/use-default-host-gate-open";
import { useRouterState } from "@tanstack/react-router";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { isHistoryPath } from "@/lib/history-search";
import {
  overlayConsumesEscape,
  overlayMeta,
  overlayPromotion,
  renderOverlayBody,
} from "@/stores/tabs/system-overlay-registry";
import { LEADER_SCOPE_SETTINGS } from "@/lib/keybindings/leader-scope";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  historyRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsVisit } from "@/stores/settings/settings-scope-store";
import { useRulesEditLifetime } from "@/components/settings/panels/permissions/rules-edit-store";

/**
 * Global host for the system-tab modal (Settings / History). Reads
 * its open state from the root overlay search params via the modal
 * hook, drives a single `<Dialog>`, and renders the kind-specific
 * content. Mounted in `__root.tsx` next to `<DesktopDialogHost />`.
 *
 * The modal adds a thin title bar (Close, and "Open as tab") and
 * the centered floating frame around the kind's body. On a wide window
 * Settings and History open as this modal unless the person moved one into
 * a tab, which then stands in for it (`systemTabHeldAsTab`).
 */
export function SystemTabModalHost(): ReactNode {
  const modal = useSystemTabModalController();
  const promoteToTab = useSystemModalPromotion(modal.active);
  useSystemTabModalRefreshGuard();
  // Mounted on Settings' routed page too, which the readiness gate lets
  // through while it holds the rest of the app: Settings and History become
  // modals only once the gate would let an ordinary route through.
  const gateOpen = useDefaultHostGateOpen();
  useEffect(() => {
    setSystemModalsAvailable(gateOpen);
    return () => {
      setSystemModalsAvailable(false);
    };
  }, [gateOpen]);
  useSystemPageBecomesModal();
  // A modal flag the URL carries while the gate is closed (this host mounted
  // only for Settings' routed page) is not drawn: the modals open over the
  // running app, and History needs a host the gate is still waiting for. It
  // shows once the gate opens. Nor is one drawn over a Settings or History
  // page on a wide window: that page is about to become its own modal
  // (`useSystemPageBecomesModal`), which replaces the flag. A tab the person
  // opened from the modal is no such page.
  const isMobile = useIsMobileViewport();
  const settingsHeldAsTab = useTabsStore(
    (state) => state.systemTabs.settings?.openedAsTab === true,
  );
  const historyHeldAsTab = useTabsStore(
    (state) => state.systemTabs.history?.openedAsTab === true,
  );
  const onSystemPage = useRouterState({
    select: (state) =>
      (isSettingsPath(state.location.pathname) && !settingsHeldAsTab) ||
      (isHistoryPath(state.location.pathname) && !historyHeldAsTab),
  });
  const shown = gateOpen && (isMobile || !onSystemPage) ? modal.active : null;
  const open = shown !== null;
  const editingTheme = useThemeLibraryStore((state) => state.draft !== null);
  // The one observer of this window's Settings opening and closing, which is
  // what ends Settings ▸ Rules' unsaved edit: always mounted, so it sees the
  // modal and the phone's Settings page alike, and outlives the modal's
  // content, which Radix remounts when `modal` flips below.
  const settingsTabOpen = useTabsStore(
    (state) => state.systemTabs.settings !== null,
  );
  const settingsRoute = useRouterState({
    select: (state) => isSettingsPath(state.location.pathname),
  });
  let surface: "modal" | "route" | "tab" | null = null;
  if (settingsHeldAsTab) surface = "tab";
  else if (shown?.kind === "settings") surface = "modal";
  else if (settingsRoute) surface = "route";
  useSettingsVisit(surface);
  useRulesEditLifetime(
    shown?.kind === "settings" || settingsTabOpen,
    settingsTabOpen,
  );

  // External-store sync - publish the live modal API for framework-free
  // callers (router adapter, keybinding dispatch, palette sources).
  useEffect(() => {
    setSystemTabModalApi(modal);
    return () => {
      setSystemTabModalApi(null);
    };
  }, [modal]);

  return (
    <DialogPrimitive.Root
      open={open}
      // The theme editor lives outside this portal so it can inspect the app.
      // Keep Settings visible while releasing its focus, pointer, and scroll locks.
      modal={!editingTheme}
      onOpenChange={(next) => {
        if (!next && !editingTheme) modal.close();
      }}
    >
      {shown === null ? null : (
        <ModalHostSurface
          active={shown}
          editingTheme={editingTheme}
          onClose={modal.close}
          onPromote={promoteToTab}
        />
      )}
    </DialogPrimitive.Root>
  );
}

function ModalHostSurface(props: SystemTabModalSurfaceProps): ReactNode {
  return props.active.kind === "settings" ? (
    <SettingsModalLifetime {...props} />
  ) : (
    <SystemTabModalSurface {...props} />
  );
}

function SettingsModalLifetime(props: SystemTabModalSurfaceProps): ReactNode {
  const held = useOpenSettingsHost();
  return (
    <SettingsDefaultHost value={held}>
      <SystemTabModalSurface {...props} />
    </SettingsDefaultHost>
  );
}

export interface SystemTabModalSurfaceProps {
  readonly active: SystemModalActive;
  readonly editingTheme: boolean;
  readonly onClose: () => void;
  /**
   * Moves the open modal into its tab; `onRejected` runs when the tab
   * navigation refuses it. `null` draws no "Open as tab".
   */
  readonly onPromote: ((onRejected: () => void) => void) | null;
}

export function SystemTabModalSurface(
  props: SystemTabModalSurfaceProps,
): ReactNode {
  const { active, editingTheme, onClose, onPromote } = props;
  const meta = useMemo(() => overlayMeta(active), [active]);
  const Icon = meta.Icon;
  const promotion = overlayPromotion(active);
  return (
    <PromotableModalFrame
      icon={<Icon className="size-4 text-muted-foreground" />}
      title={meta.label}
      // Full-screen sheet below md: the centered 80% box leaves the History
      // list unusably narrow on phones. Pure CSS (not a JS viewport check) so
      // an open modal reflows correctly when the window crosses 768px.
      contentClassName="h-[80vh] w-[80vw] max-w-[min(95vw,80rem)] max-md:h-safe-dvh max-md:w-safe-dvw max-md:max-w-none max-md:rounded-none"
      // The touch-target scope re-applies the coarse-pointer hit-slop rules
      // (home-touch-targets.css) inside this portal - the modal body renders
      // the same list chrome as the home page but portals outside the
      // `[data-home-touch-scope]` subtree HomePage sets.
      dataAttributes={{
        "data-leader-scope": LEADER_SCOPE_SETTINGS,
        "data-home-touch-scope": "",
        "data-history-navigation-surface": editingTheme ? "blocked" : "allowed",
      }}
      headerActions={
        active.kind === "settings" ? (
          <SoundtrackPlaybackControls placement="settings-modal" />
        ) : (
          <HistoryModalHeaderActions />
        )
      }
      promote={
        promotion === null || onPromote === null
          ? null
          : {
              ariaLabel: `Open ${meta.label} as a tab`,
              testId: `system-tab-modal-promote-${active.kind}`,
              // The body gets its say while it is still mounted: promotion
              // unmounts it, and the tab's body mounts only afterwards. A
              // refused promotion leaves the modal open with no tab to take
              // what was handed over, so the body takes it back.
              onPromote: () => {
                promotion.prepare();
                onPromote(promotion.abandon);
              },
            }
      }
      closeTestId={`system-tab-modal-close-${active.kind}`}
      onClose={onClose}
      onEscapeKeyDown={(event) => {
        if (overlayConsumesEscape(active)) event.preventDefault();
      }}
      // Radix remounts its content when modality changes. Let the editor's own
      // autofocus finish instead of taking focus back into Settings.
      focusOnOpen={!editingTheme}
    >
      <SystemTabModalBody active={active} onClose={onClose} />
    </PromotableModalFrame>
  );
}

/** What History puts in this header in a window as narrow as a phone. */
function HistoryModalHeaderActions(): ReactNode {
  return useMobileHeaderStore((state) =>
    state.rightActionEntries.get(historyRightActionsKey("modal")),
  );
}

function SystemTabModalBody(props: {
  readonly active: SystemModalActive;
  readonly onClose: () => void;
}): ReactNode {
  return renderOverlayBody(props.active, props.onClose);
}
