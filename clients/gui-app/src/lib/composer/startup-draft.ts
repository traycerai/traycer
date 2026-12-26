import {
  useLayoutEffect,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouterState } from "@tanstack/react-router";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { focusedChatTile } from "@/lib/composer/focused-chat-tile";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  installedAccountPreferences,
  subscribeAccountPreferences,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  useRestoredWindowChat,
  type RestoredWindowChat,
} from "@/providers/windows-bridge-context";
import type { AppRouter } from "@/router";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { epicPathname } from "@/lib/routes";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  composerDraftRowIsForeign,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import type { StartupChatTile } from "./startup-keys";
import { protectOwnedStartupText } from "./protect-owned-startup-text";

export interface StartupDraftOwner {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  readonly userId: string;
  readonly mayEdit: () => boolean;
  readonly canRetain: () => boolean;
  readonly mayConfirm: () => boolean;
  readonly maySaveOnRemoval: () => boolean;
}

function provesDraftOwner(
  tile: EpicCanvasTileRef | undefined,
  restored: RestoredWindowChat,
  userId: string,
): boolean {
  return (
    tile?.type === "chat" &&
    tile.id === restored.tile.chatId &&
    tile.hostId === restored.localHostId &&
    (tile.ownerUserId === undefined || tile.ownerUserId === userId) &&
    (tile.localDraftOwnerUserId ?? tile.ownerUserId) === userId
  );
}

function ownsDraftRow(restored: RestoredWindowChat): boolean {
  return !composerDraftRowIsForeign(
    readComposerDraftSnapshot(restored.tile),
    restored.localHostId,
  );
}

/** A saved local owner can keep interrupted typing even if its host is down. */
export function useStartupDraftOwner(
  epicId: string,
  viewTabId: string,
  tileInstanceId: string,
): StartupDraftOwner | null {
  const restored = useRestoredWindowChat();
  const namedHost = useHostDirectoryEntry(restored?.localHostId ?? null);
  const localHostId = useReactiveLocalHostId();
  const admittedUser = useAuthStore((state) =>
    admitsLocalPlane(state.status) ? (state.profile?.userId ?? null) : null,
  );
  const preferenceAccount = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
    () => null,
  );
  // The answer and not the tab: every task switch focuses another one, and the
  // readiness controller above the whole app reads this.
  const tabFocused = useTabsStore((state) => {
    const ref = selectHostFocusedRef(state);
    return ref?.kind === "epic" && ref.id === viewTabId;
  });
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[viewTabId]);
  const [accepted, setAccepted] = useState<{
    readonly restore: RestoredWindowChat;
    readonly lifetime: AccountWriteLifetime;
  } | null>(null);
  if (
    restored !== null &&
    accepted?.restore !== restored &&
    admittedUser !== null &&
    preferenceAccount === admittedUser
  ) {
    setAccepted({ restore: restored, lifetime: captureAccountWriteLifetime() });
  }
  const lifetime =
    accepted !== null && accepted.restore === restored
      ? accepted.lifetime
      : null;
  return useMemo(() => {
    const tile = canvas?.tilesByInstanceId[tileInstanceId];
    if (
      restored === null ||
      !matchesLocalHost(restored.localHostId, localHostId, namedHost?.kind) ||
      admittedUser === null ||
      preferenceAccount !== admittedUser ||
      lifetime?.accountId !== admittedUser ||
      !accountWriteLifetimeCurrent(lifetime) ||
      !tabFocused ||
      !matchesRestoredTile(restored.tile, focusedChatTile()) ||
      !matchesRestoredView(restored.tile, epicId, viewTabId, tileInstanceId) ||
      !provesDraftOwner(tile, restored, admittedUser) ||
      !ownsDraftRow(restored)
    )
      return null;

    const canRetain = (): boolean => {
      const auth = useAuthStore.getState();
      const state = useEpicCanvasStore.getState();
      return (
        admitsLocalPlane(auth.status) &&
        auth.profile?.userId === admittedUser &&
        accountWriteLifetimeCurrent(lifetime) &&
        state.openTabOrder.includes(viewTabId) &&
        state.tabsById[viewTabId]?.epicId === restored.tile.epicId &&
        provesDraftOwner(
          state.canvasByTabId[viewTabId]?.tilesByInstanceId[tileInstanceId],
          restored,
          admittedUser,
        )
      );
    };
    const mayConfirm = (): boolean => {
      const directory = getHostBindingSnapshot()?.directory;
      return (
        canRetain() &&
        ownsDraftRow(restored) &&
        matchesLocalHost(
          restored.localHostId,
          directory?.getLocalHostId() ?? null,
          directory?.findById(restored.localHostId)?.kind,
        )
      );
    };
    return {
      tile: restored.tile,
      hostId: restored.localHostId,
      canRetain,
      mayConfirm,
      userId: admittedUser,
      maySaveOnRemoval: () => {
        const state = useEpicCanvasStore.getState();
        const remaining =
          state.canvasByTabId[viewTabId]?.tilesByInstanceId[tileInstanceId];
        if (remaining !== undefined) return mayConfirm();
        // The tab or tile was just removed. The synchronous store subscriber
        // still has its last proven identity through this notification.
        const auth = useAuthStore.getState();
        const directory = getHostBindingSnapshot()?.directory;
        return (
          admitsLocalPlane(auth.status) &&
          auth.profile?.userId === admittedUser &&
          accountWriteLifetimeCurrent(lifetime) &&
          ownsDraftRow(restored) &&
          matchesLocalHost(
            restored.localHostId,
            directory?.getLocalHostId() ?? null,
            directory?.findById(restored.localHostId)?.kind,
          )
        );
      },
      mayEdit: () =>
        canRetain() &&
        ownsDraftRow(restored) &&
        matchesRestoredTile(restored.tile, focusedChatTile()),
    };
  }, [
    admittedUser,
    canvas,
    epicId,
    lifetime,
    localHostId,
    namedHost,
    preferenceAccount,
    restored,
    tabFocused,
    tileInstanceId,
    viewTabId,
  ]);
}

function matchesLocalHost(
  restoredHostId: string,
  localHostId: string | null,
  hostKind: string | undefined,
): boolean {
  return (
    (hostKind === undefined || hostKind === "local") &&
    (localHostId === null || localHostId === restoredHostId)
  );
}

function matchesRestoredTile(
  expected: StartupChatTile,
  focused: StartupChatTile | null,
): boolean {
  return (
    focused?.chatId === expected.chatId &&
    matchesRestoredView(
      expected,
      focused.epicId,
      focused.viewTabId,
      focused.tileInstanceId,
    )
  );
}

function matchesRestoredView(
  tile: StartupChatTile,
  epicId: string,
  viewTabId: string,
  tileInstanceId: string,
): boolean {
  return (
    tile.epicId === epicId &&
    tile.viewTabId === viewTabId &&
    tile.tileInstanceId === tileInstanceId
  );
}

function useSelectedStartupDraft(): StartupDraftOwner | null {
  const restore = useRestoredWindowChat();
  return useStartupDraftOwner(
    restore?.tile.epicId ?? "",
    restore?.tile.viewTabId ?? "",
    restore?.tile.tileInstanceId ?? "",
  );
}

export function useProtectStartupDraft(
  draft: StartupDraftOwner | null,
): StartupDraftOwner | null {
  const controller = getEpicSessionController();
  const epicId = draft?.tile.epicId;
  const tabId = draft?.tile.viewTabId;
  const readClaim = useCallback(
    () =>
      epicId !== undefined &&
      tabId !== undefined &&
      controller.readTabSnapshot(epicId, tabId).desktopOwnershipClaimed,
    [controller, epicId, tabId],
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      tabId === undefined ? () => undefined : controller.subscribe(listener),
    [controller, tabId],
  );
  const claimed = useSyncExternalStore(subscribe, readClaim, readClaim);
  useEffect(() => {
    if (claimed || draft?.mayEdit() !== true) return;
    controller.claimRestoredTab(draft.tile.epicId, draft.tile.viewTabId);
  }, [claimed, controller, draft]);
  useLayoutEffect(() => {
    if (draft === null) return;
    return protectOwnedStartupText(draft, () => {
      const tile = draft.tile;
      const removed =
        useEpicCanvasStore.getState().canvasByTabId[tile.viewTabId]
          ?.tilesByInstanceId[tile.tileInstanceId] === undefined;
      return (removed ? claimed : readClaim()) && draft.maySaveOnRemoval();
    });
  }, [claimed, draft, readClaim]);
  return claimed ? draft : null;
}

/**
 * The restored draft while the window shows its page, and `null` for every
 * other. Takes the router rather than reading it from context, as
 * `useStartPageShown` does for the same reader.
 */
export function useStartupDraftProtection(
  router: AppRouter,
): StartupDraftOwner | null {
  const draft = useSelectedStartupDraft();
  const restoredPathname =
    draft === null
      ? null
      : epicPathname({
          epicId: draft.tile.epicId,
          tabId: draft.tile.viewTabId,
        });
  // The answer and not the path, which every task switch changes.
  const onRestoredRoute = useRouterState({
    router,
    select: (state) => state.location.pathname === restoredPathname,
  });
  const onboardingDone = useOnboardingStore(
    (state) => state.completedAt !== null,
  );
  return useProtectStartupDraft(
    onboardingDone && onRestoredRoute ? draft : null,
  );
}
