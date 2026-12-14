import { BrowserNativeRecoveryContext } from "./browser-tile-placement-context";
import { useGuestAttempt, useTaskGuestFrame } from "./use-task-guest-frame";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import {
  isViewportReleaseDisabled,
  useBrowserViewport,
} from "./use-browser-viewport";
import { BrowserViewportToolbar } from "./browser-viewport-toolbar";
import {
  BrowserReleaseButton,
  BrowserViewportFrame,
} from "./browser-viewport-frame";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type {
  BrowserSessionProfileKind,
  BrowserTabDriver,
} from "@traycer/protocol/host/browser/contracts";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePublishBrowserGuestTile } from "@/components/epic-canvas/browser-guest/use-publish-browser-guest-tile";
import { useRegisterVisibleBrowserTile } from "@/lib/browser-view/tiles/visible-tile-registry";
import {
  isWindowBackWithoutInput,
  isWindowFocusRestore,
} from "@/lib/browser-view/tiles/window-focus-restore";
import { BrowserTileFindAdapterBridge } from "@/components/epic-canvas/renderers/browser-tile-find-adapter";
import { BrowserTileCertificateInterstitial } from "@/components/epic-canvas/renderers/browser-tile-status-panels";
import { OverGuestPage } from "@/components/browser-tile/over-guest-page";
import { BrowserTileToolbar } from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import { BrowserPasskeyCard } from "./browser-passkey-card";
import { BrowserPromptCard } from "./browser-prompt-card";
import { BrowserStartPage } from "./browser-start-page";
import { useBrowserAddressShortcut } from "@/lib/browser-view/tiles/browser-address-shortcut";
import {
  browserTileBindingId,
  browserTileEpicId,
  browserTileHostOwnsClose,
  browserTileKey,
  browserTileScope,
  browserTileViewTabKind,
  type BrowserTilePlacement,
} from "./browser-tile-placement";
import {
  useMaybeBrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { PRIMARY_TILE_CHROME_CAPABILITIES } from "@/components/epic-canvas/renderers/tile-controller";
import { useBrowserAnnotationSession } from "@/hooks/browser/use-browser-annotation-session";
import { useRemoteBrowserComputerName } from "@/hooks/browser/use-remote-browser-computer-name";
import { useElectronTabChrome } from "@/components/epic-canvas/renderers/use-electron-tile-chrome";
import { isSameBrowserViewTile } from "@/lib/browser-view/tiles/browser-view-keys";
import {
  focusBrowserGuest,
  focusBrowserGuestOnceShown,
  setBrowserGuestTakeoverHeld,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { resolveTileOverlay } from "@/components/epic-canvas/renderers/resolve-tile-overlay";
import type {
  TileOverlaySurface,
  TileOverlayView,
} from "@/components/epic-canvas/renderers/resolve-tile-overlay";
import { BROWSER_VIEW_CERTIFICATE_ERROR_REASON } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserViewCertificateErrorChange,
  BrowserViewNativeTabStatusChange,
  BrowserViewStatus,
  BrowserViewViewportPresetId,
} from "@traycer-clients/shared/platform/browser-view";
import type {
  ElectronTabBinding,
  ElectronTabSurfaceLease,
} from "@/lib/browser-view/sessions/electron-tab-directory";
import { cn } from "@/lib/utils";
import { useRunnerHost } from "@/providers/use-runner-host";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import { samePageKey } from "@/lib/links/normalize-url";
import { handlePrimaryFocus } from "@/lib/focus/primary-focus-coordinator";

function useGuestOwnershipHold(
  registrationId: string,
  instanceId: string,
  visible: boolean,
  watchOnly: boolean,
): void {
  useLayoutEffect(() => {
    setBrowserGuestTakeoverHeld(
      registrationId,
      instanceId,
      visible && watchOnly,
    );
    return () => setBrowserGuestTakeoverHeld(registrationId, instanceId, false);
  }, [registrationId, instanceId, visible, watchOnly]);
}

interface ElectronTabSurfaceNode {
  readonly instanceId: string;
  readonly hostId: string;
  readonly sessionId: string;
  readonly url: string;
  readonly viewportPreset: BrowserViewViewportPresetId;
}

interface ElectronTabSurfaceProps {
  readonly node: ElectronTabSurfaceNode;
  readonly binding: ElectronTabBinding;
  readonly placement: BrowserTilePlacement;
  /** Whether the tile body is actually on screen, not merely mounted. */
  readonly visible: boolean;
  readonly pageSessionId: string;
  readonly onRequestClose: (provenance: NestedFocusProvenance) => void;
  readonly persistViewportPreset:
    | ((preset: BrowserViewViewportPresetId) => void)
    | null;
  readonly onOpenLinkInNewTile:
    | ((
        url: string,
        disposition: "foreground" | "background",
        provenance: NestedFocusProvenance,
      ) => void)
    | null;
  /** See `BrowserTabTileProps.onRequestNewTab`. `null` falls back to a link open. */
  readonly onRequestNewTab: (() => void) | null;
  readonly onConvertToPip: (() => void) | null;
  /**
   * The native view took focus, which is a BROWSER fact this surface is the
   * only one positioned to hear - the desktop reports it per tile, and nothing
   * above the surface knows which tile the report is for.
   *
   * What a host does about it is the host's own: the canvas claims its pane's
   * activation, so the focus moves off whatever pane held it. The Start Page
   * panel has no panes and passes `null`.
   */
  readonly onNativeTileFocused: (() => void) | null;
}

interface SurfaceAttachmentState {
  readonly bindingId: string;
  readonly registrationId: string;
  readonly status: "ready" | "error";
  readonly error: string | null;
}

interface AgentTileSessionFacts {
  /**
   * The host's session record is the only source for the profile; a tile
   * cannot infer a private session from its own state, and a tile whose
   * session is not in the context yet is treated as primary.
   */
  readonly profile: BrowserSessionProfileKind;
  readonly drivenBy: readonly BrowserTabDriver[];
}

/**
 * Kept extracted rather than inlined into {@link ElectronTabSurface}: folding
 * these lookups back into that component puts it over the complexity budget,
 * which is the objective signal that the extraction is carrying its weight.
 */
function agentTileSessionFacts(
  sessions: BrowserSessionsState | null,
  sessionId: string,
  tabId: string,
): AgentTileSessionFacts {
  const session = sessions?.items.find((item) => item.sessionId === sessionId);
  if (session === undefined) return { profile: "primary", drivenBy: [] };
  const tab = session.tabs.find((item) => item.tabId === tabId);
  return { profile: session.profile, drivenBy: tab?.drivenBy ?? [] };
}

/**
 * How long a loading episode may run without settling before it resolves to
 * the stalled/retry surface (see the stall effect below).
 */
const NAVIGATION_STALL_TIMEOUT_MS = 30_000;

/**
 * The desktop's last accepted status reading for one guest incarnation, plus
 * the one fact the tile derives from the sequence of readings: whether this
 * incarnation has ever committed a document (see `resolveTileOverlay`).
 */
interface NativeTabReading {
  readonly registrationId: string;
  readonly status: BrowserViewStatus;
  readonly reason: string | null;
  readonly url: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly zoomPercent: number;
  readonly navigationAttempt: number;
  readonly documentCommitted: boolean;
}

/** What a tile knows about a guest it has not heard from: blank and loading. */
const INITIAL_TAB_READING: NativeTabReading = {
  registrationId: "",
  status: "loading",
  reason: null,
  url: "",
  canGoBack: false,
  canGoForward: false,
  zoomPercent: 100,
  navigationAttempt: 0,
  documentCommitted: false,
};

function currentTabReading(
  reading: NativeTabReading | null,
  registrationId: string,
) {
  return reading?.registrationId === registrationId
    ? reading
    : INITIAL_TAB_READING;
}

/**
 * Folds one accepted status change into the reading. `documentCommitted`
 * is the only carried-over field: true after a `ready`, cleared by `dead`
 * (the guest is re-materialized from blank), and inherited across a
 * `loading` only from a reading for the SAME registration - a previous
 * incarnation's commit says nothing about this guest.
 */
function nextTabReading(
  previous: NativeTabReading | null,
  change: BrowserViewNativeTabStatusChange,
): NativeTabReading {
  return {
    registrationId: change.registrationId,
    status: change.status,
    reason: change.reason,
    url: change.url,
    canGoBack: change.canGoBack,
    canGoForward: change.canGoForward,
    zoomPercent: change.zoomPercent,
    navigationAttempt: change.navigationAttempt,
    documentCommitted: documentCommittedAfter(previous, change),
  };
}

function documentCommittedAfter(
  previous: NativeTabReading | null,
  change: BrowserViewNativeTabStatusChange,
): boolean {
  if (change.status === "ready") return true;
  if (change.status === "dead") return false;
  if (previous === null) return false;
  if (previous.registrationId !== change.registrationId) return false;
  return previous.documentCommitted;
}

function stallEpisodeKey(
  registrationId: string,
  navigationAttempt: number,
  retryNonce: number,
): string {
  return `${registrationId}:${navigationAttempt}:${retryNonce}`;
}

/**
 * Electron tile used for agent-created pages and native session tabs.
 * Host-owned Electron tabs always use the primary browser partition.
 */
export function ElectronTabSurface(props: ElectronTabSurfaceProps) {
  const hostId = props.binding.hostId;
  const runnerHost = useRunnerHost();
  const visible = props.visible;
  const browserView = runnerHost.browserView;
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const tileRef = useRef<HTMLDivElement | null>(null);
  // The last status reading accepted from the desktop, tagged with the
  // binding registration it was reported for. The directory can replace the
  // binding under a mounted surface (a re-ensured tab is a fresh guest at
  // `about:blank`), so a reading is only ever read THROUGH the current
  // registration: a reading for another incarnation derives as the initial
  // state, not as a stale `ready` that hides the loader over a blank guest.
  const [reportedReading, setReportedReading] =
    useState<NativeTabReading | null>(null);
  // A wire `loading` with no follow-up settle would spin forever; a silent
  // stretch resolves to a terminal retry surface instead. The clock is keyed
  // on the navigation EPISODE (registration + desktop-minted attempt + local
  // retry), not on report volume: a title or zoom refresh while loading is
  // not progress and must not push the deadline out.
  const [stalledEpisode, setStalledEpisode] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const attemptedNavigationRef = useRef<AttemptedNavigation | null>(null);
  // Each navigation main starts (navigate, reload, back, forward, stop) gets
  // a new attempt, and every status carries the current one. The first
  // `ready` or `dead` of a newer attempt is that navigation ending, landed or
  // not, and is counted as it arrives: the address bar holds a submitted
  // address until the count moves.
  const [navigationsEnded, setNavigationsEnded] = useState(0);
  const lastEndedAttemptRef = useRef(-1);
  const registrationId = props.binding.registrationId;
  const reading = currentTabReading(reportedReading, registrationId);
  const status = reading.status;
  const statusReason = reading.reason;
  const statusUrl = reading.url;
  const canGoBack = reading.canGoBack;
  const canGoForward = reading.canGoForward;
  const zoomPercent = reading.zoomPercent;
  const [surfaceAttachment, setSurfaceAttachment] =
    useState<SurfaceAttachmentState | null>(null);
  const surfaceLeaseRef = useRef<ElectronTabSurfaceLease | null>(null);
  useRegisterVisibleBrowserTile({
    hostId,
    sessionId: props.node.sessionId,
    tabId: props.binding.tabId,
    visible,
  });
  const browserSessions = useMaybeBrowserSessionsContext();
  // The epic this tile's annotations would be routed into, or `null` where the
  // placement has no epic. Not a scope - see `browserTileEpicId`.
  const epicId = browserTileEpicId(props.placement);
  const showStartPage = isStartPageUrl(statusUrl, props.node.url);
  const { profile: sessionProfile, drivenBy } = agentTileSessionFacts(
    browserSessions,
    props.node.sessionId,
    props.binding.tabId,
  );
  const annotationPreferredChatId = drivenBy.at(-1)?.chatId ?? null;

  const placement = props.placement;
  const tileInstanceId = props.node.instanceId;
  const pageSessionId = props.pageSessionId;
  const tileKey = useMemo(
    () => browserTileKey(placement, tileInstanceId, pageSessionId),
    [placement, tileInstanceId, pageSessionId],
  );
  const { task, bindingId, retry } = useGuestAttempt(
    browserTileBindingId(placement, tileInstanceId),
  );
  const bindSurface = props.binding.bindSurface;
  const currentSurfaceAttachment = resolveCurrentSurfaceAttachment(
    surfaceAttachment,
    bindingId,
    registrationId,
  );
  const surfaceReady = isSurfaceReady(
    visible,
    showStartPage,
    currentSurfaceAttachment,
  );
  const frame = useTaskGuestFrame({
    epicId,
    task,
    visible,
    binding: props.binding,
    bindingId,
    surface: tileKey,
    instanceId: props.node.instanceId,
    navigationAttempt: reading.navigationAttempt,
    attached: surfaceReady,
    showStartPage,
    status,
  });
  const { blocked, locked } = frame;
  const viewport = useBrowserViewport({
    hostId,
    sessionId: props.node.sessionId,
    tabId: props.binding.tabId,
    instanceId: props.node.instanceId,
    visible,
    disabled: locked,
    pageZoom: zoomPercent / 100,
    native: true,
    registrationId: props.binding.registrationId,
  });
  const claimViewport = viewport.claim;
  useGuestOwnershipHold(
    registrationId,
    props.node.instanceId,
    visible,
    frame.hold,
  );
  usePublishBrowserGuestTile({
    opening: frame.opening,
    surfaceRef,
    stageRef: viewport.scrollRef,
    viewport: viewport.guestViewport,
    registrationId,
    instanceId: props.node.instanceId,
    viewTabId: tileKey.viewTabId,
    viewTabKind: browserTileViewTabKind(placement),
    paneId: tileKey.paneId,
    presented: surfaceReady,
    tileKey,
  });
  const surfaceError = visible
    ? (currentSurfaceAttachment?.error ?? null)
    : null;

  const { status: effectiveStatus, reason: effectiveStatusReason } =
    effectiveAgentTileStatus(
      browserView !== null,
      surfaceError,
      status,
      statusReason,
    );

  // One loading episode: this registration's guest, the attempt the desktop
  // minted for the navigation, and a local Retry count so a click clears the
  // stalled surface before the re-driven navigation's own attempt echoes.
  const stallEpisode = stallEpisodeKey(
    registrationId,
    reading.navigationAttempt,
    retryNonce,
  );
  // Terminal stall is derived, not a synchronously-reset flag: the tile is
  // stalled only when the current loading episode is the one the timer fired
  // for. A new episode - a status flip, a new attempt, a Retry - clears it
  // for free, with no setState in the effect.
  const navigationStalled =
    effectiveStatus === "loading" && stalledEpisode === stallEpisode;

  // Deterministic terminal transition: a `loading` that does not settle
  // within the window trips the stalled surface. The clock restarts only on a
  // NEW episode, so a page that keeps reporting title/zoom/in-page changes
  // for the same attempt cannot hold it off. ponytail: fixed 30s ceiling.
  useEffect(() => {
    if (effectiveStatus !== "loading") return;
    const timer = setTimeout(() => {
      setStalledEpisode(stallEpisode);
    }, NAVIGATION_STALL_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [effectiveStatus, stallEpisode]);

  const onRequestClose = props.onRequestClose;
  useEffect(() => {
    if (browserView === null) return;
    // The latch describes an attempt against the guest this subscription is
    // for. A replaced registration is a fresh guest: a pre-echo latch left
    // over from the old one would drop the new guest's first `ready` as a
    // stale settle and hold the tile at loading until the stall surface.
    attemptedNavigationRef.current = null;
    // A fresh guest numbers its attempts from zero again.
    lastEndedAttemptRef.current = -1;
    const subscription = browserView.onNativeTabStatusChange((change) => {
      if (
        change.hostId !== props.binding.hostId ||
        change.sessionId !== props.binding.sessionId ||
        change.tabId !== props.binding.tabId ||
        // The desktop reports the entry's own registration and the directory
        // publishes bindings keyed on the same id, so a mismatch is an old
        // incarnation's late report, never a settle this tile is waiting on.
        change.registrationId !== registrationId
      ) {
        return;
      }
      const current = attemptedNavigationRef.current;
      if (!isStaleSettleBeforeEcho(current, change.status, change.url)) {
        setReportedReading((previous) => nextTabReading(previous, change));
        if (
          change.status !== "loading" &&
          change.navigationAttempt > lastEndedAttemptRef.current
        ) {
          lastEndedAttemptRef.current = change.navigationAttempt;
          setNavigationsEnded((count) => count + 1);
        }
      }
      const next = nextAttemptedNavigationAfterStatus(
        current,
        change.status,
        change.url,
      );
      attemptedNavigationRef.current = next;
    });
    return () => {
      subscription.dispose();
    };
  }, [
    browserView,
    props.binding.hostId,
    props.binding.sessionId,
    props.binding.tabId,
    registrationId,
  ]);

  /**
   * Where a link the page opened goes. The whole "open a tab in this session
   * and place it beside this tile" flow belongs to the host surface, because
   * placing a tile is the one part of it that is not a browser fact - so the
   * surface only forwards the request.
   */
  const onOpenLinkInNewTile = props.onOpenLinkInNewTile;
  const onRequestNewTab = props.onRequestNewTab;

  const onNativeTileFocused = props.onNativeTileFocused;
  // Only the report is this surface's business. The desktop names the tile, so
  // the identity filter stays here - it is the same `tileKey` every other
  // bridge subscription in this file matches on - and the consequence is
  // forwarded, which is how every other host-shaped behaviour leaves this
  // body.
  useEffect(() => {
    if (browserView === null) return;
    const subscription = browserView.onTileFocused((focusedTile) => {
      if (!isSameBrowserViewTile(focusedTile, tileKey)) return;
      // Native focus can arrive over IPC before the webview's DOM event.
      // Hand off ownership before pane activation commits.
      handlePrimaryFocus(null);
      onNativeTileFocused?.();
    });
    return () => {
      subscription.dispose();
    };
  }, [browserView, onNativeTileFocused, tileKey]);

  // The page's width follows the device last used, and a window coming back
  // to the front hands focus to the guest without anyone using it - so the
  // claim waits for a press, key or scroll in the guest, never for focus.
  useEffect(() => {
    if (browserView === null || viewport.nativeShape) return;
    const subscription = browserView.onTileInteracted((interactedTile) => {
      if (!isSameBrowserViewTile(interactedTile, tileKey)) return;
      claimViewport();
    });
    return () => {
      subscription.dispose();
    };
  }, [browserView, tileKey, claimViewport, viewport.nativeShape]);

  useEffect(() => {
    if (browserView === null) return;
    const subscription = browserView.onOpenTileRequest((change) => {
      if (!isSameBrowserViewTile(change, tileKey)) return;
      // `=== true`, never a fallback: a main process older than the field
      // sends `undefined`, and absence of the gesture signal is not evidence
      // that a person clicked. A page's own `window.open` is reported to
      // Electron exactly like a `_blank` click, so without this the script
      // got a human's authority over a pending artifact request.
      onOpenLinkInNewTile?.(
        change.url,
        change.disposition,
        change.openerHadUserGesture === true ? "user" : "automatic",
      );
    });
    return () => {
      subscription.dispose();
    };
  }, [browserView, onOpenLinkInNewTile, tileKey]);

  const attachedBrowserView = surfaceReady ? browserView : null;
  const annotation = useBrowserAnnotationSession({
    browserView: annotationBrowserView(showStartPage, epicId, browserView),
    tileKey,
    status: effectiveStatus,
    epicId: epicId ?? "",
    browserHostId: props.node.hostId,
    preferredChatId: annotationPreferredChatId,
    fallbackChatId: null,
  });
  const chromeCapabilities = PRIMARY_TILE_CHROME_CAPABILITIES;
  const latchAttemptedUrl = useCallback((url: string) => {
    const current = attemptedNavigationRef.current;
    // Same URL as the in-flight attempt: keep echoSeen. The manager
    // skips navigate when requestedUrl already matches, so a reset
    // would wait for an echo that never comes.
    if (current !== null && current.url === url) return;
    const next: AttemptedNavigation = { url, echoSeen: false };
    attemptedNavigationRef.current = next;
  }, []);
  const focusPage = useCallback((): void => {
    focusBrowserGuest(registrationId);
  }, [registrationId]);
  // Enter in the address waits for the page to come on screen: a tile that
  // goes, or comes to show another guest, drops the wait.
  const cancelAddressHandOff = useRef<() => void>(() => undefined);
  useEffect(() => {
    const handOff = cancelAddressHandOff;
    return () => {
      handOff.current();
    };
  }, [registrationId]);
  const chrome = useElectronTabChrome({
    profile: sessionProfile,
    control: frame.control,
    surfaceServices: attachedBrowserView,
    tileKey,
    initialUrl: props.node.url,
    capabilities: chromeCapabilities,
    annotation,
    statusUrl,
    navigationsEnded,
    canGoBack,
    canGoForward,
    zoomPercent,
    onAttemptedUrl: latchAttemptedUrl,
    focusPage: (from, acceptance) => {
      cancelAddressHandOff.current();
      if (currentSurfaceAttachment?.status === "error") return;
      let cancelled = false;
      let cancelGuestWait = (): void => undefined;
      const cancel = (): void => {
        cancelled = true;
        from.removeEventListener("blur", leave);
        cancelGuestWait();
      };
      const leave = (): void => {
        if (document.activeElement !== from) cancel();
      };
      cancelAddressHandOff.current = cancel;
      from.addEventListener("blur", leave);
      void acceptance.then((accepted) => {
        if (cancelled) return;
        from.removeEventListener("blur", leave);
        if (!accepted || document.activeElement !== from) return;
        cancelGuestWait = focusBrowserGuestOnceShown(registrationId, from);
      });
    },
  });

  // Browser-scoped reserved chords: main claimed the keystroke from the guest
  // page (the app renderer never sees it) and named what the browser should
  // do. The policy table lives in
  // `@/lib/browser-view/reserved-chords-registration`.
  const {
    controller: chromeController,
    navigateToUrl,
    certificateError,
    certificateProceeding,
    proceedCertificate,
  } = chrome;
  const focusAddress = chromeController.focusAddress;
  useBrowserAddressShortcut({
    enabled: frame.shortcuts,
    tileRef,
    focusAddress,
  });
  const retryNavigation = useCallback(() => {
    if (!frame.canNavigate()) return;
    // Bump the episode so the derived stall clears immediately on click,
    // before the re-driven navigation's own attempt echoes back.
    setRetryNonce((nonce) => nonce + 1);
    // Re-drive the intended navigation rather than reloading the wedged
    // about:blank the initial navigation never left.
    void navigateToUrl(props.node.url);
  }, [frame, navigateToUrl, props.node.url]);
  useEffect(() => {
    if (browserView === null) return;
    const subscription = browserView.onTileCommand((event) => {
      if (locked || !isSameBrowserViewTile(event, tileKey)) return;
      switch (event.command) {
        case "newTab":
          // The guest asked for a NEW TAB, not for a url. A host surface that
          // has its own answer to that (the Start Page's chooser) takes it;
          // otherwise it degrades to opening a blank tab beside this one,
          // which is what every caller did before the two were separated.
          if (onRequestNewTab !== null) {
            onRequestNewTab();
            return;
          }
          // The reader pressed the chord; nothing scripted reaches here.
          onOpenLinkInNewTile?.(DEFAULT_BROWSER_TILE_URL, "foreground", "user");
          return;
        case "focusAddressBar":
          focusAddress();
          return;
        case "closeTab": {
          // A host surface that owns the close gets ASKED, and nothing else
          // happens here - not even the liveness guard below, because its path
          // is tombstone-first and closes a row whose device cannot be reached.
          if (browserTileHostOwnsClose(placement)) {
            onRequestClose("user");
            return;
          }
          if (
            browserSessions === null ||
            browserSessions.lifecycle !== "live"
          ) {
            return;
          }
          // Retire the tile only after the host agrees the tab is gone - a
          // refused close must not leave a live tab with no tile.
          void browserSessions
            .closeTab(props.node.sessionId, props.binding.tabId)
            .then(() => onRequestClose("user"))
            .catch(() => {
              toast.error("Couldn't close the browser tab. Try again.");
            });
          return;
        }
      }
    });
    return () => {
      subscription.dispose();
    };
  }, [
    focusAddress,
    locked,
    browserSessions,
    browserView,
    onRequestClose,
    onOpenLinkInNewTile,
    onRequestNewTab,
    placement,
    props.binding.tabId,
    props.node.sessionId,
    tileKey,
  ]);

  useEffect(() => {
    if (!shouldAttachSurface(visible, showStartPage)) return;
    let active = true;
    void bindSurface({
      bindingId,
      surface: tileKey,
    })
      .then((lease) => {
        if (!active) {
          void lease.detach();
          return;
        }
        surfaceLeaseRef.current = lease;
        setSurfaceAttachment({
          bindingId,
          registrationId,
          status: "ready",
          error: null,
        });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        cancelAddressHandOff.current();
        setSurfaceAttachment({
          bindingId,
          registrationId,
          status: "error",
          error:
            cause instanceof Error
              ? cause.message
              : "The browser surface could not be attached.",
        });
      });
    return () => {
      active = false;
      const lease = surfaceLeaseRef.current;
      surfaceLeaseRef.current = null;
      if (lease !== null) void lease.detach();
      setSurfaceAttachment(null);
    };
  }, [bindSurface, bindingId, registrationId, showStartPage, tileKey, visible]);

  const remoteComputerName = useRemoteBrowserComputerName(hostId);
  const shownCertificateError = reportedCertificateError(
    certificateError,
    effectiveStatus,
    effectiveStatusReason,
  );
  const overlay = withCertificateCard(
    shownCertificateError !== null,
    resolveTileOverlay(
      effectiveStatus,
      surfaceReady && !blocked,
      navigationStalled,
      reading.documentCommitted,
    ),
  );

  return (
    <div
      className="flex h-full w-full flex-col bg-canvas text-foreground"
      onPointerDownCapture={(event) => {
        if (!locked) viewport.onInteraction(event);
      }}
      onFocusCapture={(event) => {
        // Focus the window hands around on its way back is nobody using the
        // tile; only a press or a key is.
        if (
          locked ||
          isWindowFocusRestore(event.target) ||
          isWindowBackWithoutInput()
        )
          return;
        viewport.onInteraction(event);
      }}
      data-testid={`agent-browser-tile-${props.node.instanceId}`}
      ref={tileRef}
    >
      <BrowserTileFindAdapterBridge
        browserView={locked ? null : attachedBrowserView}
        tileKey={tileKey}
      />
      <BrowserTileToolbar
        navigationOnly={locked}
        controller={{
          ...chromeController,
          disabled: frame.navigationDisabled,
          computerName: remoteComputerName,
          viewport: viewport.controller,
        }}
        loading={effectiveStatus === "loading"}
        pictureInPicture={{
          disabled: props.onConvertToPip === null,
          convert: () => props.onConvertToPip?.(),
        }}
      />
      <div className="contents" inert={locked}>
        <BrowserViewportToolbar controller={viewport.controller} />
        <BrowserReleaseButton
          shown={viewport.canRelease}
          disabled={isViewportReleaseDisabled(viewport)}
          onRelease={viewport.release}
        />
      </div>
      <BrowserViewportFrame
        waitingForPaint={blocked}
        viewport={viewport}
        surfaceRef={surfaceRef}
        registrationId={registrationId}
      >
        <ElectronTabSurfaceBaseLayer
          showStartPage={showStartPage}
          visible={visible}
          scope={browserTileScope(placement)}
          hostId={hostId}
          onNavigate={(url) => {
            if (!frame.canAct() || viewport.watchOnly) return;
            void navigateToUrl(url);
          }}
        />
        <div
          hidden={showStartPage}
          // Transparent is not hidden: without this a presented, live guest
          // still exposes the loader's role and "Loading" text to assistive
          // tech. Hide it from AT whenever it is not the shown layer.
          aria-hidden={!overlay.visible}
          className={cn(
            "absolute inset-0 z-20 flex min-h-0 flex-col items-center justify-center gap-3 px-4 text-center",
            overlay.visible ? "opacity-100" : "opacity-0",
            // Pointer events are gated on the guest not yet being interactive,
            // NOT on the same flag that hides the overlay: a presented, live
            // guest must never be click-blocked by a stale loader. A terminal
            // surface keeps them so its Retry stays clickable.
            overlay.blocking ? "pointer-events-auto" : "pointer-events-none",
          )}
          role={overlay.surface === "loading" ? "status" : "alert"}
          aria-live={overlay.surface === "loading" ? "polite" : "assertive"}
          aria-busy={
            overlay.visible ? overlay.surface === "loading" : undefined
          }
        >
          <ElectronTabSurfaceStatus
            surface={overlay.surface}
            reason={effectiveStatusReason}
            hostId={hostId}
            retryDisabled={frame.navigationDisabled}
            onRetry={retryNavigation}
            onReattach={retry}
          />
        </div>
        <GuestReconnect
          blocked={blocked}
          failed={frame.failed}
          status={effectiveStatus}
          stalled={navigationStalled}
          retry={retry}
        />
        <BrowserPromptCard
          shown={shouldAttachSurface(visible, showStartPage)}
          registrationId={registrationId}
          focusPage={focusPage}
        />
        <BrowserPasskeyCard
          shown={shouldAttachSurface(visible, showStartPage)}
          registrationId={registrationId}
          focusPage={focusPage}
        />
        <OverGuestPage registrationId={registrationId}>
          <BrowserTileCertificateInterstitial
            certificateError={shownCertificateError}
            proceeding={certificateProceeding}
            onProceed={proceedCertificate}
          />
        </OverGuestPage>
      </BrowserViewportFrame>
    </div>
  );
}

function GuestReconnect(props: {
  readonly blocked: boolean;
  readonly failed: boolean;
  readonly status: BrowserViewStatus;
  readonly stalled: boolean;
  readonly retry: () => void;
}) {
  const recovery = use(BrowserNativeRecoveryContext);
  if (!props.blocked || props.status === "dead" || props.stalled) return null;
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-canvas text-ui-sm"
      data-open-fallback=""
    >
      {props.failed ? (
        <>
          <span role="status">No new frame from this tab.</span>
          <Button
            data-pane-navigation=""
            size="sm"
            variant="outline"
            onClick={props.retry}
          >
            Retry
          </Button>
        </>
      ) : (
        <span role="status">Reconnecting to the browser…</span>
      )}
      {recovery}
    </div>
  );
}

/**
 * The certificate card, while the tab's status still reports its error. Main
 * leaves that status only through another one - a navigation that commits, a
 * new load, a crash - whoever drove the tab, so a card the tile's own
 * controls never cleared stops showing then, and cannot hide a later dead
 * surface.
 */
function reportedCertificateError(
  certificateError: BrowserViewCertificateErrorChange | null,
  status: BrowserViewStatus,
  reason: string | null,
): BrowserViewCertificateErrorChange | null {
  if (status !== "dead") return null;
  if (reason !== BROWSER_VIEW_CERTIFICATE_ERROR_REASON) return null;
  return certificateError;
}

/**
 * A certificate error arrives as a `dead` status and as its own card, which
 * names the error and carries Proceed. The card is the whole surface for it:
 * the tile's overlay is neither drawn nor in the way while the card is up, or
 * its dead surface would sit over the card.
 */
function withCertificateCard(
  certificateCardShown: boolean,
  overlay: TileOverlayView,
): TileOverlayView {
  if (!certificateCardShown) return overlay;
  return { visible: false, blocking: false, surface: "loading" };
}

/**
 * The start page stands in for the blank address, whatever placement the tile
 * is in - it is the launcher a fresh tab opens on, not an epic surface. Any
 * other address has no base layer of its own: the renderer-owned guest is
 * the surface, positioned over this element by the guest host.
 */
function ElectronTabSurfaceBaseLayer(props: {
  readonly showStartPage: boolean;
  readonly visible: boolean;
  readonly scope: HostResourceScope;
  readonly hostId: string;
  readonly onNavigate: (url: string) => void;
}) {
  if (!props.showStartPage) return null;
  return (
    <BrowserStartPage
      scope={props.scope}
      hostId={props.hostId}
      browserRunsOnHost={false}
      visible={props.visible}
      onNavigate={props.onNavigate}
    />
  );
}

function isStartPageUrl(statusUrl: string, initialUrl: string): boolean {
  const liveUrl = statusUrl.length > 0 ? statusUrl : initialUrl;
  return liveUrl === DEFAULT_BROWSER_TILE_URL;
}

/**
 * Null browser view on BOTH inert paths, not just the start page: an
 * annotation is captured into a chat in an epic, so a placement with no epic
 * has nowhere to put one. Without the `epicId === null` half, a Start Page tab
 * sitting on a real page would render an enabled Annotate button whose capture
 * routes through an empty epic id and resolves no targets at all - an overlay
 * that works and then attaches to nothing.
 */
function annotationBrowserView<T>(
  showStartPage: boolean,
  epicId: string | null,
  browserView: T | null,
): T | null {
  return showStartPage || epicId === null ? null : browserView;
}

function isSurfaceReady(
  visible: boolean,
  showStartPage: boolean,
  attachment: SurfaceAttachmentState | null,
): boolean {
  return visible && !showStartPage && attachment?.status === "ready";
}

function shouldAttachSurface(
  visible: boolean,
  showStartPage: boolean,
): boolean {
  return visible && !showStartPage;
}

function resolveCurrentSurfaceAttachment(
  attachment: SurfaceAttachmentState | null,
  bindingId: string,
  registrationId: string,
): SurfaceAttachmentState | null {
  if (attachment === null || attachment.bindingId !== bindingId) return null;
  if (attachment.registrationId !== registrationId) return null;
  return attachment;
}

interface ElectronTabSurfaceStatusProps {
  readonly surface: TileOverlaySurface;
  readonly reason: string | null;
  readonly hostId: string;
  readonly retryDisabled?: boolean;
  readonly onRetry: () => void;
  readonly onReattach: () => void;
}

/** Shows only lifecycle states reported by the native browser owner. */
function ElectronTabSurfaceStatus(props: ElectronTabSurfaceStatusProps) {
  const recovery = use(BrowserNativeRecoveryContext);
  if (props.surface === "dead") {
    return (
      <>
        <div className="text-ui-base font-medium">Browser tab unavailable</div>
        <ElectronTabSurfaceReason reason={props.reason} hostId={props.hostId} />
        {recovery ? (
          <Button
            data-pane-navigation=""
            size="sm"
            variant="outline"
            onClick={props.onReattach}
          >
            Retry
          </Button>
        ) : null}
        {recovery}
      </>
    );
  }
  if (props.surface === "stalled") {
    return (
      <>
        <div className="text-ui-base font-medium">This page did not load</div>
        <ElectronTabSurfaceReason reason={props.reason} hostId={props.hostId} />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.retryDisabled}
          onClick={props.onRetry}
        >
          Retry
        </Button>
        {recovery}
      </>
    );
  }
  return (
    <>
      <AgentSpinningDots
        className="shrink-0"
        testId={undefined}
        variant={undefined}
      />
      <div className="text-ui-base font-medium">Loading</div>
      <ElectronTabSurfaceReason reason={props.reason} hostId={props.hostId} />
    </>
  );
}

function ElectronTabSurfaceReason(props: {
  readonly reason: string | null;
  readonly hostId: string;
}) {
  const entry = useHostDirectoryEntry(props.hostId);
  return (
    <div className="flex max-w-[min(90vw,32rem)] flex-col items-center gap-1 text-ui-sm text-muted-foreground">
      {props.reason === null ? null : <span>{props.reason}</span>}
      <TooltipWrapper
        label={hostNameFromLabel(entry?.label ?? null, props.hostId)}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          className="text-ui-xs text-muted-foreground/70 underline decoration-dotted underline-offset-2 outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Host details
        </button>
      </TooltipWrapper>
    </div>
  );
}

function effectiveAgentTileStatus(
  nativeAvailable: boolean,
  surfaceError: string | null,
  status: BrowserViewStatus,
  statusReason: string | null,
): { readonly status: BrowserViewStatus; readonly reason: string | null } {
  if (!nativeAvailable) {
    return { status: "dead", reason: "Native browser views are unavailable." };
  }
  if (surfaceError !== null) return { status: "dead", reason: surfaceError };
  return { status, reason: statusReason };
}

interface AttemptedNavigation {
  readonly url: string;
  readonly echoSeen: boolean;
}

/**
 * True when a settle's URL is the latched attempt's own page completing,
 * tolerating the trailing-slash / hash / http↔https differences a site
 * introduces between the submitted URL and where the tab commits.
 * `samePageKey` keys http(s) URLs on host+path+query (scheme-insensitive);
 * a non-http(s) latch (e.g. `about:blank`) falls back to exact equality.
 */
// eslint-disable-next-line react-refresh/only-export-components -- test-only export; the component's own callers use this helper directly, the export exists only for the latch unit tests.
export function settleMatchesLatch(
  latchUrl: string,
  settledUrl: string,
): boolean {
  const a = samePageKey(latchUrl);
  const b = samePageKey(settledUrl);
  return a !== null && b !== null ? a === b : latchUrl === settledUrl;
}

/**
 * Address submit (and back/forward) latches {url, echoSeen:false}.
 * navigate() emits a synchronous `loading` echo before loadURL, so the
 * first loading status after such an attempt is its echo (echoSeen=true),
 * and a later `ready` then clears the latch. A `ready` that arrives before
 * that echo is normally a stale settle from a previous attempt - ignore it
 * (newest submit wins; do not let it replace the latch or feed the toolbar
 * state).
 *
 * Exception: a back/forward history nav or a session reconnect re-attach
 * settles straight to `ready` with NO loading echo. Such a settle whose URL
 * matches the latch (`settleMatchesLatch`) is that very attempt completing,
 * not a stale one - accept it and clear the latch. Only an echo-less `ready`
 * whose URL does NOT match the latch is still dropped as stale.
 *
 * That URL-match also closes the "Residual B" resubmit-same-URL cases:
 * resubmitting B when the manager skips navigate (requestedUrl already B)
 * emits no echo, but the eventual `ready` for B now matches the latch and
 * clears it instead of sitting inert.
 *
 * A submit whose URL equals the active latch is a no-op (echoSeen stays) -
 * see `latchAttemptedUrl`.
 *
 * `dead` keeps the latch so a later Retry still upserts the submitted URL
 * rather than the pre-submit page. The dead branch currently has no Retry
 * button; if Retry is ever exposed there it must force reload (user-tile
 * `reloadTile`), not rely on upsert identity - manager already set
 * requestedUrl to the attempt before loadURL failed.
 */
function nextAttemptedNavigationAfterStatus(
  current: AttemptedNavigation | null,
  status: BrowserViewStatus,
  settledUrl: string,
): AttemptedNavigation | null {
  if (current === null) return null;
  // Dead-state Retry, if ever exposed, must use a forced reload path like
  // the user tile's reloadTile rather than upsert identity.
  if (status === "dead") return current;
  if (status === "loading") {
    if (current.echoSeen) return current;
    return { url: current.url, echoSeen: true };
  }
  // Echo-less `ready` for a different page is still a stale pre-echo settle;
  // keep waiting. Echo seen, or a settle that matches the latch (echo-less
  // history/reconnect settle), is this attempt completing - clear it.
  if (!current.echoSeen && !settleMatchesLatch(current.url, settledUrl)) {
    return current;
  }
  return null;
}

function isStaleSettleBeforeEcho(
  current: AttemptedNavigation | null,
  status: BrowserViewStatus,
  settledUrl: string,
): boolean {
  return (
    current !== null &&
    status === "ready" &&
    !current.echoSeen &&
    !settleMatchesLatch(current.url, settledUrl)
  );
}
