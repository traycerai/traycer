import {
  use,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { BrowserViewTileKey } from "@traycer-clients/shared/platform/browser-view";
import { InTileModalContext } from "@/components/epic-canvas/assistant/in-tile-modal-context";
import type { HostedTileViewTabKind } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { useDialogBranch } from "@/components/ui/dialog";
import {
  browserGuestCssAnchorName,
  browserGuestCssClipAnchorName,
  browserGuestCssClipSizeAnchorName,
  browserGuestLayer,
  clearBrowserGuestTilePlacement,
  markBrowserGuestTile,
  setBrowserGuestTilePlacement,
  showBrowserGuestInModal,
  subscribeBrowserGuestOverlays,
  unmarkBrowserGuestTile,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import {
  notifyTileRects,
  registerTileRect,
} from "@/lib/browser-view/tiles/tile-rect-registry";

export function usePublishBrowserGuestTile(input: {
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly stageRef: RefObject<HTMLElement | null> | null;
  readonly registrationId: string;
  readonly viewport: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly autoFit: boolean;
    readonly requestId: string | null;
  } | null;
  readonly instanceId: string;
  readonly viewTabId: string;
  readonly viewTabKind: HostedTileViewTabKind;
  readonly paneId: string;
  readonly presented: boolean;
  readonly tileKey: BrowserViewTileKey | null;
}): void {
  const [owner] = useState(() => Symbol("browser-guest-tile"));
  const {
    presented,
    registrationId,
    instanceId,
    surfaceRef,
    stageRef,
    viewTabId,
    viewTabKind,
    paneId,
    tileKey,
    viewport,
  } = input;
  const anchorName = browserGuestCssAnchorName(registrationId);
  const clipAnchorName = browserGuestCssClipAnchorName(registrationId);
  const clipSizeAnchorName = browserGuestCssClipSizeAnchorName(registrationId);
  const width = viewport?.width ?? null;
  const height = viewport?.height ?? null;
  const scale = viewport?.scale ?? null;
  const autoFit = viewport?.autoFit ?? true;
  const requestId = viewport?.requestId ?? null;

  const inModal = use(InTileModalContext);
  useLayoutEffect(
    () =>
      inModal ? showBrowserGuestInModal(registrationId, viewTabId) : undefined,
    [inModal, registrationId, viewTabId],
  );
  // The page is outside the modal's dialog, which would take the focus back
  // from it and keep a scroll from it.
  const modalLayer = useSyncExternalStore(subscribeBrowserGuestOverlays, () =>
    inModal ? browserGuestLayer(registrationId) : null,
  );
  useDialogBranch(modalLayer);
  // The dialog hides all that is outside it from a screen reader, too.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null || modalLayer === null) return;
    surface.setAttribute("aria-owns", modalLayer.id);
    return () => surface.removeAttribute("aria-owns");
  }, [surfaceRef, modalLayer]);

  useLayoutEffect(() => {
    const stage = stageRef?.current;
    if (stage === undefined || stage === null || !presented) return;
    stage.style.setProperty("anchor-name", clipAnchorName);
    stage.style.setProperty("--browser-clip-size-anchor", clipSizeAnchorName);
    return () => {
      if (stage.style.getPropertyValue("anchor-name") === clipAnchorName)
        stage.style.removeProperty("anchor-name");
      if (
        stage.style.getPropertyValue("--browser-clip-size-anchor") ===
        clipSizeAnchorName
      )
        stage.style.removeProperty("--browser-clip-size-anchor");
    };
  }, [clipAnchorName, clipSizeAnchorName, presented, stageRef]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface !== null) {
      surface.style.setProperty("anchor-name", anchorName);
      markBrowserGuestTile(surface, registrationId);
    }
    setBrowserGuestTilePlacement(owner, {
      registrationId,
      instanceId,
      viewTabId,
      viewTabKind,
      paneId,
      presented,
      viewport:
        width === null || height === null || scale === null
          ? null
          : { width, height, scale, autoFit, requestId },
    });
  }, [
    anchorName,
    instanceId,
    owner,
    paneId,
    presented,
    registrationId,
    surfaceRef,
    viewTabId,
    viewTabKind,
    width,
    height,
    scale,
    autoFit,
    requestId,
  ]);

  // Geometry updates keep the guest bound. Only identity loss/unmount releases
  // its placement; an effect cleanup per resize would briefly park it offscreen.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    return () => {
      if (surface?.style.getPropertyValue("anchor-name") === anchorName)
        surface.style.removeProperty("anchor-name");
      if (surface !== null) unmarkBrowserGuestTile(surface, registrationId);
      clearBrowserGuestTilePlacement(owner, registrationId);
    };
  }, [anchorName, owner, registrationId, surfaceRef]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null || tileKey === null || !presented) return;
    const unregister = registerTileRect(tileKey, surface);
    const observer = new ResizeObserver(notifyTileRects);
    observer.observe(surface);
    return () => {
      observer.disconnect();
      unregister();
    };
  }, [presented, surfaceRef, tileKey]);
}
