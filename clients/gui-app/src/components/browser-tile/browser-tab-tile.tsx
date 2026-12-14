import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type {
  BrowserReopenTabHere,
  BrowserSessionsState,
  PendingBrowserTabRequest,
  RemoteDesktopAcceptance,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { BrowserTileComputerName } from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import { logBrowserOpenSpan } from "@/lib/browser-view/sessions/browser-open-perf";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewViewportPresetId } from "@traycer-clients/shared/platform/browser-view";
import { isBrowserSessionsV1NoWindowBindingRefusal } from "@traycer-clients/shared/host-transport/browser-contracts-v1-bridge";
import { ElectronTabSurface } from "./agent-browser-tile";
import {
  BrowserContinueHereButton,
  BrowserNativeElsewhereNote,
  BrowserNativeElsewhereSurface,
} from "./browser-native-elsewhere-surface";
import { offersContinueHere } from "./browser-native-elsewhere";
import {
  BrowserPeekTile,
  type BrowserCrashRecoveryChange,
  type BrowserPeekCompleteMeaning,
  type BrowserPeekNode,
  type BrowserTileOpening,
} from "./browser-peek-tile";
import {
  browserTileHostOwnsClose,
  browserTileScope,
  type BrowserTileNode,
  type BrowserTilePlacement,
} from "./browser-tile-placement";
import { useBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { BrowserCrashRetryPendingContext } from "./browser-tile-placement-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useElectronTabBindingOnHost,
  type ElectronTabBinding,
} from "@/lib/browser-view/sessions/electron-tab-directory";
import {
  browserPeekFrameKey,
  clearLastBrowserPeekFrame,
  useBrowserPeekFrameGeneration,
  useBrowserPeekFrameOwner,
  useLastBrowserPeekFrame,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
import {
  hostLabelAtSentenceStart,
  useHostReachability,
} from "@/hooks/agent/use-host-reachability";
import { useRemoteBrowserComputerName } from "@/hooks/browser/use-remote-browser-computer-name";

/**
 * The shared browser tab tile: the binding wait, the wake window and its
 * deadline, the demotion note, and the electron-versus-peek switch. Everything
 * here is placement-independent, which is what lets the task canvas and the
 * Start Page panel render the same tile.
 *
 * Every canvas fact this used to read - tile visibility, the close path, the
 * epic, viewport persistence, link opening, picture-in-picture - arrives as a
 * prop from the host surface's adapter. That is enforced, not merely intended:
 * `src/__tests__/browser-tile-canvas-boundary.test.ts` fails if this file or
 * either surface imports the canvas store or the tile-open routing.
 */
export interface BrowserTabTileProps {
  readonly opening?: BrowserTileOpening | undefined;
  readonly setupOnly?: boolean;
  readonly placement: BrowserTilePlacement;
  readonly node: BrowserTileNode;
  /** Whether the tile body is actually on screen, not merely mounted. */
  readonly visible: boolean;
  /**
   * The native surface's page-session identity. Opaque; the desktop never
   * interprets it, and it only has to be stable for one mounted tile.
   */
  readonly pageSessionId: string;
  readonly onRequestClose: (provenance: NestedFocusProvenance) => void;
  /** `null` where the host surface does not persist a viewport choice. */
  readonly persistViewportPreset:
    | ((preset: BrowserViewViewportPresetId) => void)
    | null;
  /**
   * Where a link the page wants in a new tab goes. The disposition is the
   * page's own: a background open (middle/ctrl/cmd-click) must not steal
   * focus from the tab the reader is on.
   */
  readonly onOpenLinkInNewTile:
    | ((
        url: string,
        disposition: "foreground" | "background",
        provenance: NestedFocusProvenance,
      ) => void)
    | null;
  /**
   * The guest's own "new tab" chord, which is a different request from a link
   * open even though both used to arrive on `onOpenLinkInNewTile`.
   *
   * They cannot be told apart there: the chord is delivered as
   * `onOpenLinkInNewTile(DEFAULT_BROWSER_TILE_URL, "foreground")`, which is
   * byte-identical to a page calling `window.open("about:blank")`. The Start
   * Page needs them separated - a chord opens its chooser, while a real popup
   * must still open a host tab the page can then navigate - so the two are
   * separate props rather than one callback with a url heuristic.
   *
   * `null` falls back to the link path, which is exactly the canvas behavior
   * this replaced, so the canvas adapter passes `null` and is unchanged.
   */
  readonly onRequestNewTab: (() => void) | null;
  /**
   * The native view for this tile took focus.
   *
   * A host-shaped consequence of a browser fact, in the same shape as the two
   * above: the canvas claims its pane's activation so the focus leaves
   * whatever pane held it, and the Start Page panel - which has no panes -
   * passes `null`.
   */
  readonly onNativeTileFocused: (() => void) | null;
  readonly onConvertToPip: (() => void) | null;
}

/** Request-only chrome mounts no browser transport or native surface. */
export function PendingBrowserTabTile(props: {
  readonly request: PendingBrowserTabRequest;
  readonly onRequestClose: (provenance: NestedFocusProvenance) => void;
}) {
  const computerName = useRemoteBrowserComputerName(props.request.hostId);
  const measured = useRef(false);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (measured.current) return;
      measured.current = true;
      logBrowserOpenSpan(
        "click-to-placeholder",
        props.request,
        props.request.clickedAt,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [props.request]);
  return (
    <div
      className="flex h-full min-h-0 flex-col"
      aria-label="Opening browser tab"
    >
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-ui-sm text-muted-foreground">
          {props.request.requestedUrl}
        </span>
        <BrowserTileComputerName name={computerName} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close browser tab"
          onClick={() => props.onRequestClose("user")}
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 text-muted-foreground"
        role="status"
      >
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        <span>Opening browser tab…</span>
      </div>
    </div>
  );
}

interface BrowserTabTileSurfaceProps extends BrowserTabTileProps {
  readonly recoveryActive: boolean;
  readonly onCrashRecoveryChange: (change: BrowserCrashRecoveryChange) => void;
  readonly hostUnreachable: boolean;
  readonly hostLabel: string;
  readonly frameGeneration: number;
  readonly session: BrowserSessionInfo | undefined;
  readonly tab: BrowserSessionInfo["tabs"][number] | undefined;
  readonly binding: ElectronTabBinding | null;
  readonly inventoryReady: boolean;
  /**
   * Whether THIS client could place a native tab on the session's host
   * (`BrowserSessionsState.canMaterializeElectron`). Every other input here is
   * a host-side fact that describes some other client's window, and reading
   * only those is what stranded a viewer-only client on an Electron session:
   * `kind === "electron"` with no binding read as "my native tab is
   * reconnecting" on a client that has no native tabs to reconnect.
   */
  readonly canMaterializeElectron: boolean;
  readonly supportsNativeBrowserShape: boolean;
  /**
   * THIS renderer's desktop window id, or `null` off Electron - the string the
   * host echoes as `BrowserTabInfo.boundWindowId` for the route holding a
   * tab's binding. `lib/windows/desktop-window-id.ts` records why those two
   * are the same string rather than two ids describing one window.
   */
  readonly desktopWindowId: string | null;
  readonly wakeRequested: boolean;
  readonly wakeExpired: boolean;
  readonly onRequestWake: () => void;
  /**
   * The reason a `@1` host gave for refusing to place this tab in a window, or
   * `null` on every line that can express one.
   *
   * A terminal fact rather than an error: the frozen `browser.sessions` line
   * has no window-bound tabs at all, so the refusal is the same for every tab,
   * every window and every retry. It displaces the reconnect wait because that
   * wait is a guess about a binding that is on its way, and here none is.
   */
  readonly attachUnsupportedReason: string | null;
  /**
   * "Show here": move this tab's native guest out of the window that holds it
   * and into this one, page state intact. Rejects with the host's reason,
   * which the note toasts before putting its button back.
   */
  readonly onShowHere: () => Promise<void>;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
  readonly reopenTabHere: BrowserReopenTabHere | null;
  readonly remoteDesktopPlacementPending: boolean;
  readonly remoteWakeStatus: "pending" | "placed" | null;
}

/**
 * What the host's `complete` frame means for a peek standing in for this
 * session, which is entirely a question about the client reading it: the frame
 * says "this tab is Electron-placed and has no viewer plane here", and only
 * the client knows whether that Electron tab is its own.
 */
function browserPeekCompleteMeaning(
  runtimeKind: BrowserSessionInfo["runtime"]["kind"],
  canMaterializeElectron: boolean,
): BrowserPeekCompleteMeaning {
  if (runtimeKind !== "electron") return "ended";
  return canMaterializeElectron ? "native-handoff" : "native-elsewhere";
}

/**
 * Whether the host has said, as a fact, that this tab's native binding is held
 * by a route in some OTHER desktop window.
 *
 * This is the question the tile used to answer by timing - "no binding after
 * the deadline, so it must be elsewhere" - which mislabels four states that
 * have nothing to do with another window: a same-window reload whose rebind
 * stalls, a create still pending on this window's own route, the gap between a
 * window closing and the host noticing, and a rebind that failed outright. The
 * host knows which subscriber holds the binding and which window that
 * subscriber speaks for, so it says so on `boundWindowId` and the tile reads
 * it. `null` is not "elsewhere": it is "no route holds this tab", which is
 * exactly the case the timing-based reconnect wait still covers.
 */
function tabBoundInAnotherWindow(
  session: BrowserSessionInfo,
  tab: BrowserSessionInfo["tabs"][number],
  desktopWindowId: string | null,
): boolean {
  if (session.runtime.kind !== "electron") return false;
  if (tab.boundWindowId === null) return false;
  return tab.boundWindowId !== desktopWindowId;
}

/**
 * Whether a live Electron tab is drawn in a desktop app on another device,
 * which only a reload can bring here. An accepted remote desktop's other
 * windows count: the host moves a live tab between windows only on the
 * host's own machine. A co-located desktop's other window is
 * {@link tabBoundInAnotherWindow}'s case.
 */
function tabOpenOnAnotherDevice(
  session: BrowserSessionInfo,
  tab: BrowserSessionInfo["tabs"][number],
  desktopWindowId: string | null,
  remoteDesktopAcceptance: RemoteDesktopAcceptance | null,
): boolean {
  if (session.runtime.kind !== "electron" || tab.boundWindowId === null) {
    return false;
  }
  if (remoteDesktopAcceptance?.accepted === true) {
    return tab.boundWindowId !== remoteDesktopAcceptance.desktopWindowId;
  }
  return (
    tab.nativePlacement?.locality === "remote" &&
    tab.boundWindowId !== desktopWindowId
  );
}

/**
 * The live tab holding `session` on another device, or `null` when none of
 * `session`'s tabs are currently drawn on another device.
 */
function holdingTabOnAnotherDevice(
  session: BrowserSessionInfo,
  desktopWindowId: string | null,
  remoteDesktopAcceptance: RemoteDesktopAcceptance | null,
): BrowserSessionInfo["tabs"][number] | null {
  if (session.runtime.kind !== "electron") return null;
  return (
    session.tabs.find((tab) =>
      tabOpenOnAnotherDevice(
        session,
        tab,
        desktopWindowId,
        remoteDesktopAcceptance,
      ),
    ) ?? null
  );
}

/** A session is one runtime, so any of its tabs on another device holds all of them there. */
function sessionHeldOnAnotherDevice(
  session: BrowserSessionInfo,
  desktopWindowId: string | null,
  remoteDesktopAcceptance: RemoteDesktopAcceptance | null,
): boolean {
  return (
    holdingTabOnAnotherDevice(
      session,
      desktopWindowId,
      remoteDesktopAcceptance,
    ) !== null
  );
}

/**
 * The activation edge that asks the host to attach this tab on THIS window's
 * route: the body is on screen, this client could place a native tab on the
 * session's host, and no route has handed it a binding.
 *
 * That covers every state the ask is for - a dormant tab, a dormant session's
 * first native birth, and a tab whose binding has not arrived - and it is
 * deliberately NOT narrowed to `runtime.kind === "electron"`, because a
 * dormant session's birth resolves its route from scratch and is exactly the
 * case that would otherwise land in whichever window happens to be the
 * scope's default.
 *
 * `canMaterializeElectron` is what keeps a viewer from ever asking, standing
 * in for the gate it cannot sit below: the branch this precedes is an early
 * return inside the surface, and no effect can follow one.
 */
function shouldRequestTabAttach(args: {
  readonly canMaterializeElectron: boolean;
  readonly inventoryReady: boolean;
  readonly visible: boolean;
  readonly session: BrowserSessionInfo | undefined;
  readonly tab: BrowserSessionInfo["tabs"][number] | undefined;
  readonly binding: ElectronTabBinding | null;
  readonly desktopWindowId: string | null;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
  readonly hostReachable: boolean;
  /**
   * The host has already said it cannot place a tab in a window at all. Asking
   * again is not a retry, it is the same refusal - and re-asking on every
   * activation is what kept the tile in a reconnect loop instead of telling
   * the reader to update the host.
   */
  readonly attachUnsupported: boolean;
  readonly suppressRemoteTabAttach: boolean;
}): boolean {
  if (args.suppressRemoteTabAttach || args.attachUnsupported) return false;
  if (!args.canMaterializeElectron || !args.inventoryReady) return false;
  if (!args.visible || !args.hostReachable) return false;
  if (args.session === undefined || args.tab === undefined) return false;
  if (args.tab.status === "crashed") return false;
  if (args.binding !== null) return false;
  // Looking never relocates: a session live on another device stays there
  // until the reader presses Continue here.
  if (
    sessionHeldOnAnotherDevice(
      args.session,
      args.desktopWindowId,
      args.remoteDesktopAcceptance,
    )
  ) {
    return false;
  }
  // A LIVE headless session is neither of the two cases above and must not
  // ask. `canMaterializeElectron` is a property of the CLIENT, not of the
  // session, so without this term every local agent-driven Playwright tile on
  // a desktop satisfies every other term - a headless session never publishes
  // a native binding - and asks the host to place its tab natively on nothing
  // but being looked at. The two intended cases both survive: a dormant
  // session's first native birth is a dormant TAB, and a tab whose binding has
  // not arrived is on an `electron` session.
  return (
    args.session.runtime.kind === "electron" || args.tab.status === "dormant"
  );
}

/**
 * Whether the tile shows this tab streamed rather than as a native tab.
 *
 * A client that cannot place a native tab on this host takes it
 * unconditionally: every branch after it waits on a binding this client can
 * never be handed, so the viewer is the only one that can ever resolve. A
 * dormant sibling of a session live on another device is not this window's to
 * wake: streaming it would attach it on that device's window and read as
 * "Going native" here, so it takes the missing-binding branch, which offers
 * Continue here.
 */
function streamsTab(
  props: BrowserTabTileSurfaceProps,
  session: BrowserSessionInfo,
  tab: BrowserSessionInfo["tabs"][number],
): boolean {
  if (props.recoveryActive) return true;
  // Older desktops need the native surface or its missing-binding actions.
  // Even an explicit Reopen cannot make a legacy peer handle crash Retry.
  if (
    tab.status === "crashed" &&
    session.runtime.kind === "electron" &&
    props.canMaterializeElectron
  )
    return props.supportsNativeBrowserShape;
  if (props.remoteWakeStatus === "placed") return false;
  if (session.runtime.kind !== "electron" || !props.canMaterializeElectron) {
    return true;
  }
  if (props.binding !== null) return false;
  if (tab.status !== "dormant" && !props.wakeRequested) return false;
  return !(
    props.reopenTabHere !== null &&
    sessionHeldOnAnotherDevice(
      session,
      props.desktopWindowId,
      props.remoteDesktopAcceptance,
    )
  );
}

interface StreamedTabPresentation {
  readonly identity: string;
  readonly frameGeneration: number;
  readonly node: BrowserPeekNode;
  readonly completeMeans: BrowserPeekCompleteMeaning;
}

function isPendingPlacement(
  props: BrowserTabTileSurfaceProps,
  session: BrowserSessionInfo,
  tab: BrowserSessionInfo["tabs"][number],
): boolean {
  return (
    tab.status !== "crashed" &&
    !props.recoveryActive &&
    (props.remoteWakeStatus === "pending" ||
      (props.remoteDesktopPlacementPending &&
        session.runtime.kind === "dormant"))
  );
}

function currentStreamedTab(
  props: BrowserTabTileSurfaceProps,
): StreamedTabPresentation | null {
  const { session, tab } = props;
  if (!props.inventoryReady || session === undefined || tab === undefined)
    return null;
  if (isPendingPlacement(props, session, tab)) return null;
  if (!streamsTab(props, session, tab)) return null;
  return {
    identity: browserPeekFrameKey(props.node),
    frameGeneration: props.frameGeneration,
    node: {
      instanceId: props.node.instanceId,
      hostId: props.node.hostId,
      sessionId: props.node.sessionId,
      tabId: props.node.tabId,
      initialUrl: tab.url,
      runtimeRevision: session.runtime.revision,
    },
    completeMeans: browserPeekCompleteMeaning(
      session.runtime.kind,
      props.canMaterializeElectron,
    ),
  };
}

function sameStreamedTab(
  a: StreamedTabPresentation | null,
  b: StreamedTabPresentation | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.identity === b.identity &&
    a.frameGeneration === b.frameGeneration &&
    a.node.initialUrl === b.node.initialUrl &&
    a.node.runtimeRevision === b.node.runtimeRevision &&
    a.completeMeans === b.completeMeans
  );
}

function retainedStreamOnLoss(
  retained: StreamedTabPresentation | null,
  props: BrowserTabTileSurfaceProps,
  loss: boolean,
): StreamedTabPresentation | null {
  if (!loss || retained === null || props.setupOnly || props.opening)
    return null;
  if (retained.frameGeneration !== props.frameGeneration) return null;
  return retained.identity === browserPeekFrameKey(props.node)
    ? retained
    : null;
}

/** A dormant tab can request placement, but it cannot use a legacy
 * subscription to wake and then drive the page. The live catalog row
 * causes the selected route to bind the first real viewer. */
function BrowserTabWake({ node, reopenTabHere }: BrowserTabTileSurfaceProps) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <span role="status">Reconnecting to the browser…</span>
      {reopenTabHere ? (
        <BrowserContinueHereButton
          sessionId={node.sessionId}
          tabId={node.tabId}
          targetWindowId={null}
          reopenTabHere={reopenTabHere}
          size="sm"
          onFailure={setError}
        />
      ) : null}
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}

function renderStreamedTab(
  props: BrowserTabTileSurfaceProps,
  stream: StreamedTabPresentation,
  held: boolean,
) {
  // Crash recovery already suppresses its media subscription until retry.
  if (
    props.setupOnly &&
    !props.recoveryActive &&
    props.tab?.status !== "crashed"
  )
    return <BrowserTabWake {...props} />;
  return (
    <BrowserPeekTile
      opening={props.opening}
      setupOnly={props.setupOnly === true}
      scope={browserTileScope(props.placement)}
      node={stream.node}
      visible={props.visible}
      recoveryActive={props.recoveryActive}
      onCrashRecoveryChange={props.onCrashRecoveryChange}
      hostUnreachable={held}
      onConvertToPip={props.onConvertToPip}
      onRequestNewTab={props.onRequestNewTab}
      onRequestCloseTab={
        browserTileHostOwnsClose(props.placement)
          ? () => props.onRequestClose("user")
          : null
      }
      completeMeans={stream.completeMeans}
    />
  );
}

function BrowserTabTileSurface(props: BrowserTabTileSurfaceProps) {
  const loss = props.hostUnreachable || !props.inventoryReady;
  const current = currentStreamedTab(props);
  const [retained, setRetained] = useState<StreamedTabPresentation | null>(
    loss ? null : current,
  );
  if (!loss && !sameStreamedTab(current, retained)) setRetained(current);
  const opening = props.opening;
  // A bound tab may not fall through to a native placement, held image or a
  // second viewer when the ordinary inventory changes under it.
  useLayoutEffect(() => {
    if (opening && (loss || !current)) opening.fail();
  }, [opening, loss, current]);
  if (opening && (loss || !current)) return null;
  const retainedOnLoss = retainedStreamOnLoss(retained, props, loss);
  if (retainedOnLoss !== null)
    return renderStreamedTab(props, retainedOnLoss, true);
  if (props.hostUnreachable) {
    return (
      <BrowserTabDormantPlaceholder
        key={JSON.stringify([
          browserPeekFrameKey(props.node),
          props.frameGeneration,
        ])}
        node={props.node}
        independent={props.placement.kind === "landing"}
        hostLabel={props.hostLabel}
      />
    );
  }
  if (!props.inventoryReady) {
    return (
      <div className="flex h-full w-full items-center justify-center px-4 text-ui-sm text-muted-foreground">
        Loading browser session…
      </div>
    );
  }
  if (props.session === undefined || props.tab === undefined) {
    return (
      <div className="flex h-full w-full items-center justify-center px-4 text-ui-sm text-muted-foreground">
        Browser tab is no longer available.
      </div>
    );
  }
  if (isPendingPlacement(props, props.session, props.tab)) {
    return (
      <div className="flex h-full w-full items-center justify-center px-4 text-ui-sm text-muted-foreground">
        Loading browser session…
      </div>
    );
  }
  if (current !== null) return renderStreamedTab(props, current, false);

  if (props.binding === null) {
    return (
      <BrowserTabMissingBindingSurface
        session={props.session}
        tab={props.tab}
        desktopWindowId={props.desktopWindowId}
        remoteDesktopAcceptance={props.remoteDesktopAcceptance}
        reopenTabHere={props.reopenTabHere}
        attachUnsupportedReason={props.attachUnsupportedReason}
        onShowHere={props.onShowHere}
        onRequestWake={props.onRequestWake}
        wakeRequested={props.wakeRequested}
        wakeExpired={props.wakeExpired}
      />
    );
  }

  return (
    <ElectronTabSurface
      node={{
        instanceId: props.node.instanceId,
        hostId: props.node.hostId,
        sessionId: props.node.sessionId,
        url: props.tab.url,
        viewportPreset: props.node.viewportPreset,
      }}
      binding={props.binding}
      placement={props.placement}
      visible={props.visible}
      pageSessionId={props.pageSessionId}
      onRequestClose={props.onRequestClose}
      persistViewportPreset={props.persistViewportPreset}
      onOpenLinkInNewTile={props.onOpenLinkInNewTile}
      onRequestNewTab={props.onRequestNewTab}
      onConvertToPip={props.onConvertToPip}
      onNativeTileFocused={props.onNativeTileFocused}
    />
  );
}

function BrowserTabMissingBindingSurface(props: {
  readonly session: BrowserSessionInfo;
  readonly tab: BrowserSessionInfo["tabs"][number];
  readonly desktopWindowId: string | null;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
  readonly reopenTabHere: BrowserReopenTabHere | null;
  readonly attachUnsupportedReason: string | null;
  readonly onShowHere: () => Promise<void>;
  readonly onRequestWake: () => void;
  readonly wakeRequested: boolean;
  readonly wakeExpired: boolean;
}) {
  // Below the `canMaterializeElectron` gate above, so a remote viewer never
  // reaches it - a viewer has no window for the tab to be "elsewhere" from,
  // and its own branch already says `native-elsewhere`. Before the wait
  // rather than after it: the wait is a guess about elapsed time and this is
  // the host's answer, so it displaces the spinner and pre-empts the
  // reopen alert instead of sitting behind ten seconds of one.
  // Before both, because it answers the question they are guessing at. On
  // this line `boundWindowId` is lifted to null for every tab, so the note
  // below can never be reached and the wait below it never ends: the tab is
  // not coming back to THIS window, and no window it could be moved to is
  // nameable. The refusal is the answer, so it is what the reader is shown.
  if (props.attachUnsupportedReason !== null) {
    return (
      <BrowserTabAttachUnsupportedNote reason={props.attachUnsupportedReason} />
    );
  }
  const holdingTab = holdingTabOnAnotherDevice(
    props.session,
    props.desktopWindowId,
    props.remoteDesktopAcceptance,
  );
  if (props.reopenTabHere !== null && holdingTab !== null) {
    const nativePlacement =
      props.tab.nativePlacement ?? holdingTab.nativePlacement;
    // An agent's session stays where it is: the note says where, and the
    // other-window and wake branches below would each misread it.
    if (!offersContinueHere(props.session)) {
      return <BrowserNativeElsewhereNote nativePlacement={nativePlacement} />;
    }
    return (
      <BrowserNativeElsewhereSurface
        sessionId={props.session.sessionId}
        tabId={props.tab.tabId}
        nativePlacement={nativePlacement}
        targetWindowId={
          props.remoteDesktopAcceptance?.accepted === true
            ? props.remoteDesktopAcceptance.desktopWindowId
            : props.desktopWindowId
        }
        reopenTabHere={props.reopenTabHere}
      />
    );
  }
  if (
    tabBoundInAnotherWindow(props.session, props.tab, props.desktopWindowId)
  ) {
    return <BrowserTabOtherWindowNote onShowHere={props.onShowHere} />;
  }
  return (
    <BrowserTabRebindWait
      onWake={props.onRequestWake}
      wakeRequested={props.wakeRequested}
      wakeExpired={props.wakeExpired}
    />
  );
}

/**
 * How long a bound-for-life native tab may go without a renderer binding
 * before the tile stops calling it a reconnect. The window only has to cover
 * a desktop-side re-publish (a `browser.sessions` reconnect re-announces every
 * live binding), so seconds, not minutes - past it the wait is not transient
 * and an unbounded spinner is indistinguishable from a lost tab.
 */
const BROWSER_TAB_REBIND_DEADLINE_MS = 10_000;

/**
 * The bounded half of the null-binding wait. Below the deadline this is the
 * ordinary reconnect spinner; past it the tab is offered the same wake path a
 * dormant tab takes, which asks the host to attach the tab again and publish a
 * fresh binding.
 *
 * Only the initial wait owns a timer here. A legacy crash stays on this
 * surface during Reopen, so use the parent's wake deadline for that attempt.
 */
function BrowserTabRebindWait(props: {
  readonly onWake: () => void;
  readonly wakeRequested: boolean;
  readonly wakeExpired: boolean;
}) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (props.wakeRequested || props.wakeExpired) return;
    const timer = setTimeout(() => {
      setExpired(true);
    }, BROWSER_TAB_REBIND_DEADLINE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [props.wakeRequested, props.wakeExpired]);

  if (props.wakeRequested || (!props.wakeExpired && !expired)) {
    return (
      <div
        role="status"
        aria-label="Reconnecting browser tab"
        aria-busy
        className="flex h-full w-full items-center justify-center px-4 text-ui-sm text-muted-foreground"
      >
        Reconnecting browser tab…
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid="browser-tab-rebind-timeout"
      className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-ui-sm text-muted-foreground"
    >
      <p className="max-w-md">
        This browser tab did not come back from its window. Reopening it starts
        a fresh view of the same page.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={props.onWake}>
        Reopen tab
      </Button>
    </div>
  );
}

/**
 * A host too old to place a tab in a window, and the end of the road for this
 * tile's native branch.
 *
 * `role="alert"` and not `status`, unlike the other-window note: that one is a
 * standing fact with a gesture that resolves it, and this is a dead end with
 * nothing the reader can do inside the app. The reason is rendered rather than
 * restated, because the bridge writes it about the HOST for exactly this
 * surface - "this tab is busy" would send a reader looking for a tab problem
 * that does not exist - and duplicating the sentence here would let the two
 * drift.
 *
 * No "Reopen tab" and no spinner: both would promise a retry that is refused
 * identically every time.
 */
function BrowserTabAttachUnsupportedNote(props: { readonly reason: string }) {
  return (
    <div
      role="alert"
      data-testid="browser-tab-attach-unsupported"
      className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-ui-sm text-muted-foreground"
    >
      <p className="max-w-md">{props.reason}</p>
    </div>
  );
}

/**
 * A tab whose native binding is held by another desktop window's route, and
 * the one gesture that moves it here.
 *
 * "Show here" is a `moveTab` frame, not an attach: the tile's ordinary
 * per-activation `attachTab` is reject-never-relocate by construction, which
 * is what keeps a tab from being yanked between windows by nothing more than
 * being looked at. The move is a deliberate press, so it is the one frame
 * allowed to displace a live guest - and the host serializes it against every
 * competing attach, create and reconcile before touching anything.
 *
 * The button lives OUTSIDE the `browser-tab-other-window` node so that node
 * stays exactly its copy: the note is what a reader is told, the button is
 * what they may do about it, and a test that pins the wording should not have
 * to spell the control too.
 *
 * Pending is the note's own state rather than a prop, because the only thing
 * that ends it is this promise - and it is cleared on SETTLE, not only on
 * rejection. A successful move normally unmounts this whole branch before its
 * ack even arrives: the host publishes `sessionUpdated` with `boundWindowId`
 * naming this window from `handleElectronTabProvisioned`, ahead of the frame
 * router's ack, so there is no button left to flash back. What the `finally`
 * is for is the other resolve - an `ok` ack whose binding does not land here,
 * which the host's degrade-to-attach arm can produce - where clearing only on
 * rejection would leave a disabled button forever.
 *
 * The pending state is `disabled` plus an inline spinner and NEVER a swapped
 * label (`AGENTS.md`'s pending-UX rule): the copy above stays put and the
 * button keeps saying what it does. A rejection is the reader's answer - the
 * host's reason, toasted. `role="status"` rather than `alert`: nothing is
 * wrong, this is a standing fact about where the tab is.
 */
function BrowserTabOtherWindowNote(props: {
  readonly onShowHere: () => Promise<void>;
}) {
  const [moving, setMoving] = useState(false);
  const onShowHere = props.onShowHere;
  const showHere = useCallback(() => {
    setMoving(true);
    void onShowHere()
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Couldn't show the browser tab here. Try again.",
        );
      })
      .finally(() => {
        setMoving(false);
      });
  }, [onShowHere]);

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center">
      <div
        role="status"
        data-testid="browser-tab-other-window"
        className="text-ui-sm text-muted-foreground"
      >
        Open in your other window
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={moving}
        aria-live="polite"
        onClick={showHere}
      >
        {moving ? (
          <AgentSpinningDots
            className={undefined}
            testId="browser-tab-show-here-spinner"
            variant={undefined}
          />
        ) : null}
        Show here
      </Button>
    </div>
  );
}

/**
 * Dormant placeholder for a tile whose OWN host is `unreachable`.
 * Never rendered for `busy` - a busy host is still
 * reachable (`useHostReachability`/`isHostReachable`), and the live tile
 * keeps rendering as-is/connecting through that state.
 *
 * Only independent Start Page tabs use the legacy dormant cache. A task
 * needs a new grant and producer proof. The tile reconnects once the
 * host's lease returns, through the same reactive `useHostReachability` read
 * that put it here.
 */
function BrowserTabDormantPlaceholder(props: {
  readonly independent: boolean;
  readonly node: BrowserTileNode;
  readonly hostLabel: string;
}) {
  const lastFrame = useLastBrowserPeekFrame(browserPeekFrameKey(props.node));
  return (
    <div
      className="relative flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden bg-canvas px-4 text-center"
      data-testid="browser-session-dormant-placeholder"
    >
      {!props.independent || lastFrame === null ? null : (
        <img
          src={lastFrame.src}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="absolute inset-0 h-full w-full object-contain opacity-30 grayscale"
        />
      )}
      <div className="relative z-10 max-w-md text-ui-sm text-muted-foreground">
        <div className="font-medium text-foreground">
          {hostLabelAtSentenceStart(props.hostLabel)}
        </div>
        <div>Host is unreachable. This tile will reconnect on its own.</div>
      </div>
    </div>
  );
}

/**
 * One-line dismissible note for a session that just lost its Electron
 * runtime (`runtime.kind` flip electron -> headless on a revision bump).
 * The tab keeps working, streamed instead of native, but silently loses
 * annotate/find/DevTools/zoom - this is the only surface that says so.
 */
function BrowserRuntimeDemotionNote(props: {
  readonly hostLabel: string;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="browser-runtime-demotion-note"
      // muted-fill-ok: this banner carries its own border-b border-border,
      // so a muted collapse loses the wash and not the band underneath it.
      className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-ui-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        Continuing streamed from {props.hostLabel}
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={props.onDismiss}
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

/**
 * Tracks the electron -> headless transition for one session across
 * revision bumps and whether the reader has dismissed the note for the
 * revision that caused it.
 *
 * Only the headless frame raises it. A move to headless can pass through a
 * dormant frame first, so the last runtime that was not dormant is what says
 * it came from Electron; a dormant frame on its own - a suspend, or a move
 * that comes back up as Electron - is not a demotion.
 *
 * Adjusted during render (React's documented "adjusting state when props
 * change") rather than in an effect: an effect would trip
 * `react-hooks/set-state-in-effect`, and would also paint one stale commit
 * before the transition is recorded.
 */
function useRuntimeDemotionNote(
  runtimeKind: BrowserSessionInfo["runtime"]["kind"] | null,
  runtimeRevision: number | null,
): {
  readonly visible: boolean;
  readonly dismiss: () => void;
} {
  const [prev, setPrev] = useState<{
    readonly kind: BrowserSessionInfo["runtime"]["kind"];
    readonly revision: number;
    /** The last runtime that was not dormant, up to this one, was Electron. */
    readonly fromElectron: boolean;
  } | null>(null);
  const [demotedRevision, setDemotedRevision] = useState<number | null>(null);

  if (
    runtimeKind !== null &&
    runtimeRevision !== null &&
    (prev === null ||
      prev.kind !== runtimeKind ||
      prev.revision !== runtimeRevision)
  ) {
    setPrev({
      kind: runtimeKind,
      revision: runtimeRevision,
      fromElectron:
        runtimeKind === "electron" ||
        (runtimeKind === "dormant" && prev !== null && prev.fromElectron),
    });
    // Re-promoted back to Electron: the note's premise (streamed instead of
    // native) no longer holds, so clear it rather than leaving it stuck on
    // until someone dismisses a note about a demotion that already reversed.
    if (runtimeKind === "electron") {
      setDemotedRevision(null);
    } else if (
      runtimeKind === "headless" &&
      prev !== null &&
      prev.fromElectron &&
      prev.revision !== runtimeRevision
    ) {
      setDemotedRevision(runtimeRevision);
    }
  }

  // Dismissing clears the demotion outright: a LATER demotion sets a new
  // revision, so there is nothing a separate "dismissed" revision can say that
  // this cannot.
  const dismiss = useCallback(() => {
    setDemotedRevision(null);
  }, []);

  return { visible: demotedRevision !== null, dismiss };
}

/**
 * This client is a desktop app on a machine other than the session's host,
 * accepted as a place for its tabs or not. Off the desktop there is no window
 * id; a desktop on the host's own machine places native tabs unaccepted.
 */
function onRemoteDesktop(
  desktopWindowId: string | null,
  canMaterializeElectron: boolean,
  remoteDesktopAcceptance: RemoteDesktopAcceptance | null,
): boolean {
  return (
    desktopWindowId !== null &&
    (!canMaterializeElectron || remoteDesktopAcceptance?.accepted === true)
  );
}

interface RemoteWakeState {
  readonly tabId: string;
  readonly generation: number;
  readonly dormantRevision: number;
  readonly outcome: "placed" | "stream";
}

interface RemoteDormantWakeTarget {
  readonly sessionId: string;
  readonly tabId: string;
  readonly url: string;
  readonly desktopWindowId: string;
  readonly dormantRevision: number;
}

function resolveMatchingWakeState(args: {
  readonly state: RemoteWakeState | null;
  readonly tabId: string;
  readonly connectionGeneration: number;
  readonly runtimeKind: BrowserSessionInfo["runtime"]["kind"] | null;
  readonly runtimeRevision: number | null;
  readonly binding: ElectronTabBinding | null;
}): RemoteWakeState | null {
  const { state } = args;
  if (state === null || args.binding !== null) return null;
  if (
    state.tabId !== args.tabId ||
    state.generation !== args.connectionGeneration
  ) {
    return null;
  }
  if (
    args.runtimeKind === "dormant" &&
    args.runtimeRevision !== state.dormantRevision
  ) {
    return null;
  }
  return state;
}

/**
 * Suppresses legacy `attachTab` hints whenever remote placement owns the
 * branch (dormant sessions, dormant sibling tabs on accepted remote electron
 * sessions, and viewer-only headless sessions).
 */
function shouldSuppressRemoteTabAttach(
  accepted: boolean,
  runtimeKind: BrowserSessionInfo["runtime"]["kind"] | null,
  tabStatus: BrowserSessionInfo["tabs"][number]["status"] | null,
): boolean {
  if (!accepted) return false;
  return (
    runtimeKind === "dormant" ||
    runtimeKind === "headless" ||
    (runtimeKind === "electron" && tabStatus === "dormant")
  );
}

function resolveRemoteDormantWakeTarget(args: {
  readonly remoteAcceptance: RemoteDesktopAcceptance | null;
  readonly canMaterializeElectron: boolean;
  readonly inventoryReady: boolean;
  readonly visible: boolean;
  readonly hostReachable: boolean;
  readonly session: BrowserSessionInfo | undefined;
  readonly tab: BrowserSessionInfo["tabs"][number] | undefined;
  readonly binding: ElectronTabBinding | null;
}): RemoteDormantWakeTarget | null {
  if (args.remoteAcceptance === null || !args.remoteAcceptance.accepted) {
    return null;
  }
  if (!args.canMaterializeElectron || !args.inventoryReady) return null;
  if (!args.visible || !args.hostReachable) return null;
  if (args.binding !== null) return null;
  const session = args.session;
  const tab = args.tab;
  if (session === undefined || tab === undefined) return null;
  if (
    session.runtime.kind !== "dormant" &&
    session.runtime.kind !== "electron"
  ) {
    return null;
  }
  // A dormant sibling of a session live on another device would be split
  // from it by a wake here.
  if (
    sessionHeldOnAnotherDevice(
      session,
      args.remoteAcceptance.desktopWindowId,
      args.remoteAcceptance,
    )
  ) {
    return null;
  }
  if (tab.status !== "dormant") return null;
  return {
    sessionId: session.sessionId,
    tabId: tab.tabId,
    url: tab.url,
    desktopWindowId: args.remoteAcceptance.desktopWindowId,
    dormantRevision: session.runtime.revision,
  };
}

function recordMonotonicRemoteWakeOutcome(
  previous: RemoteWakeState | null,
  entry: RemoteWakeState,
): RemoteWakeState {
  if (previous !== null && previous.generation > entry.generation) {
    return previous;
  }
  if (
    previous !== null &&
    previous.generation === entry.generation &&
    previous.tabId === entry.tabId &&
    previous.dormantRevision > entry.dormantRevision
  ) {
    return previous;
  }
  return entry;
}

function deriveRemoteWakeStatus(args: {
  readonly eligible: boolean;
  readonly outcome: "placed" | "stream" | null;
  readonly binding: ElectronTabBinding | null;
  readonly wakeActive: boolean;
  readonly wakeExpired: boolean;
  readonly placedExpired: boolean;
  readonly runtimeKind: BrowserSessionInfo["runtime"]["kind"] | null;
}): "pending" | "placed" | null {
  if (args.outcome === "stream") return null;
  if (args.outcome === "placed") {
    if (!args.eligible) {
      const keepingPlaced =
        args.binding === null &&
        !args.wakeActive &&
        !args.wakeExpired &&
        !args.placedExpired &&
        (args.runtimeKind === "dormant" || args.runtimeKind === "electron");
      return keepingPlaced ? "placed" : null;
    }
    return args.placedExpired ? null : "placed";
  }
  return args.eligible ? "pending" : null;
}

function useRemoteDormantSessionWake(args: {
  readonly sessions: BrowserSessionsState;
  readonly session: BrowserSessionInfo | undefined;
  readonly tab: BrowserSessionInfo["tabs"][number] | undefined;
  readonly tabId: string;
  readonly visible: boolean;
  readonly hostReachable: boolean;
  readonly binding: ElectronTabBinding | null;
  readonly wakeActive: boolean;
  readonly wakeExpired: boolean;
}): {
  readonly suppressRemoteTabAttach: boolean;
  readonly remoteWakeStatus: "pending" | "placed" | null;
} {
  const remoteAcceptance = args.sessions.remoteDesktopAcceptance ?? null;
  const runtimeKind = args.session?.runtime.kind ?? null;
  const suppressRemoteTabAttach = shouldSuppressRemoteTabAttach(
    remoteAcceptance?.accepted === true,
    runtimeKind,
    args.tab?.status ?? null,
  );
  const wakeTarget = resolveRemoteDormantWakeTarget({
    remoteAcceptance,
    canMaterializeElectron: args.sessions.canMaterializeElectron,
    inventoryReady: args.sessions.inventoryReady,
    visible: args.visible,
    hostReachable: args.hostReachable,
    session: args.session,
    tab: args.tab,
    binding: args.binding,
  });
  const eligible = wakeTarget !== null;
  const connectionGeneration = args.sessions.connectionGeneration;
  const [wakeState, setWakeState] = useState<RemoteWakeState | null>(null);
  const matchedWake = resolveMatchingWakeState({
    state: wakeState,
    tabId: args.tabId,
    connectionGeneration,
    runtimeKind,
    runtimeRevision: args.session?.runtime.revision ?? null,
    binding: args.binding,
  });
  const wakeOutcome = matchedWake?.outcome ?? null;
  const [placedExpiredKey, setPlacedExpiredKey] = useState<string | null>(null);
  const placedKey =
    matchedWake?.outcome === "placed"
      ? `${args.tabId}:${connectionGeneration}:${matchedWake.dormantRevision}`
      : null;
  const placedExpired = placedKey !== null && placedExpiredKey === placedKey;
  const wakeSentKeyRef = useRef<string | null>(null);
  /**
   * The wake still unanswered, by key. Hiding the tile ends its target but not
   * the request, so the sent key outlives the hide while this is set: coming
   * back to the same tab, connection and revision must not ask again.
   */
  const wakeInFlightKeyRef = useRef<string | null>(null);

  if (args.binding !== null && wakeState !== null) {
    setWakeState(null);
  }

  useEffect(() => {
    if (placedKey === null || args.binding !== null) return;
    const timer = setTimeout(() => {
      setPlacedExpiredKey(placedKey);
    }, BROWSER_TAB_REBIND_DEADLINE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [args.binding, placedKey]);

  useLayoutEffect(() => {
    if (wakeTarget === null || wakeOutcome !== null) {
      if (
        wakeTarget === null &&
        wakeOutcome === null &&
        wakeInFlightKeyRef.current === null
      ) {
        wakeSentKeyRef.current = null;
      }
      return;
    }
    const wakeKey = `${args.tabId}:${connectionGeneration}:${wakeTarget.dormantRevision}`;
    if (wakeSentKeyRef.current === wakeKey) return;
    wakeSentKeyRef.current = wakeKey;
    wakeInFlightKeyRef.current = wakeKey;
    const answered = (): void => {
      if (wakeInFlightKeyRef.current === wakeKey) {
        wakeInFlightKeyRef.current = null;
      }
    };
    const sentOnGeneration = connectionGeneration;
    const sentAtRevision = wakeTarget.dormantRevision;
    const targetTabId = args.tabId;
    void args.sessions
      .openTabOnWindow(
        wakeTarget.sessionId,
        wakeTarget.tabId,
        wakeTarget.url,
        wakeTarget.desktopWindowId,
      )
      .then(
        (outcome) => {
          answered();
          const nextOutcome =
            outcome.ok && outcome.tabId === targetTabId ? "placed" : "stream";
          setWakeState((previous) =>
            recordMonotonicRemoteWakeOutcome(previous, {
              tabId: targetTabId,
              generation: sentOnGeneration,
              dormantRevision: sentAtRevision,
              outcome: nextOutcome,
            }),
          );
        },
        () => {
          answered();
          setWakeState((previous) =>
            recordMonotonicRemoteWakeOutcome(previous, {
              tabId: targetTabId,
              generation: sentOnGeneration,
              dormantRevision: sentAtRevision,
              outcome: "stream",
            }),
          );
        },
      );
  }, [
    args.sessions,
    args.tabId,
    connectionGeneration,
    wakeOutcome,
    wakeTarget,
  ]);

  return {
    suppressRemoteTabAttach,
    remoteWakeStatus: deriveRemoteWakeStatus({
      eligible,
      outcome: wakeOutcome,
      binding: args.binding,
      wakeActive: args.wakeActive,
      wakeExpired: args.wakeExpired,
      placedExpired,
      runtimeKind,
    }),
  };
}

function isReadyNativeTab(
  sessions: BrowserSessionsState,
  session: BrowserSessionInfo | undefined,
  tab: BrowserSessionInfo["tabs"][number] | undefined,
  binding: ElectronTabBinding | null,
): boolean {
  return (
    sessions.inventoryReady &&
    sessions.lifecycle === "live" &&
    sessions.canMaterializeElectron &&
    session?.runtime.kind === "electron" &&
    tab?.status === "ready" &&
    binding !== null
  );
}

function useCrashRecovery(
  node: BrowserTileNode,
  frameGeneration: number,
  readyNativeTab: boolean,
): {
  readonly active: boolean;
  readonly onChange: (change: BrowserCrashRecoveryChange) => void;
} {
  const notePending = use(BrowserCrashRetryPendingContext);
  useLayoutEffect(() => () => notePending?.(false), [notePending]);
  const recoveryIdentity = JSON.stringify([
    browserPeekFrameKey(node),
    frameGeneration,
  ]);
  const [recovery, setRecovery] = useState<{
    readonly identity: string;
    readonly phase: "pending" | "failed";
  } | null>(null);
  // Inventory can precede the acknowledgement. After a refusal, a live
  // local binding may arrive later, but its absence must never cause attach.
  const active =
    recovery?.identity === recoveryIdentity &&
    (recovery.phase === "pending" || !readyNativeTab);
  if (recovery !== null && !active) setRecovery(null);
  return {
    active,
    onChange: (change) => {
      notePending?.(change === "pending");
      if (change === "pending") {
        setRecovery({ identity: recoveryIdentity, phase: change });
        return;
      }
      setRecovery((current) => {
        if (current?.identity !== recoveryIdentity) return current;
        return change === "failed" ? { ...current, phase: change } : null;
      });
    },
  };
}

function canWakeBrowserTab(
  opening: BrowserTileOpening | undefined,
  recovering: boolean,
) {
  return opening === undefined && !recovering;
}

export function BrowserTabTile(props: BrowserTabTileProps) {
  const frameGeneration = useBrowserPeekFrameGeneration();
  useBrowserPeekFrameOwner(browserPeekFrameKey(props.node), frameGeneration);
  const sessions = useBrowserSessionsContext();
  const attachTab = sessions.attachTab;
  const moveTab = sessions.moveTab;
  const reachability = useHostReachability(props.node.hostId);
  const desktopWindowId = useDesktopWindowId();
  const session = sessions.items.find(
    (item) => item.sessionId === props.node.sessionId,
  );
  const tab = session?.tabs.find((item) => item.tabId === props.node.tabId);
  const binding = useElectronTabBindingOnHost(
    props.node.sessionId,
    props.node.tabId,
    props.node.hostId,
  );
  const { active: recoveryActive, onChange: onCrashRecoveryChange } =
    useCrashRecovery(
      props.node,
      frameGeneration,
      isReadyNativeTab(sessions, session, tab, binding),
    );
  const demotionNote = useRuntimeDemotionNote(
    session?.runtime.kind ?? null,
    session?.runtime.revision ?? null,
  );
  // Bounded, not latched: once the reader has asked for the tab back, the
  // wake path stays selected for one BROWSER_TAB_REBIND_DEADLINE_MS window -
  // the same deadline the reconnect wait itself uses, long enough to cover
  // the peek tile's own attach round trip. `wakeRequestedAt` is written ONLY
  // by the "Reopen tab" click, which is also the only place a fresh request
  // clears `wakeWindowExpired`; the timer that flips it back to `true` is
  // armed once per click (keyed on `wakeRequestedAt` alone) and keeps
  // counting down regardless of binding transitions in between - a binding
  // arriving doesn't need to reset anything, because a bound tab already
  // wins over the wake branch below purely by requiring `binding === null`,
  // and a stale expiry is inert while bound. `wakeActive`/`wakeExpired` are
  // plain reads of that state at render time (render must stay pure, so
  // `Date.now()` is read only inside the click handler and the effect, never
  // here) - if a LATER reconnect drops the binding again after the window
  // has already elapsed, it reads straight as expired, the same actionable
  // alert a fresh expiry produces, never a phantom headless projection or an
  // infinite spinner.
  const [wakeRequestedAt, setWakeRequestedAt] = useState<number | null>(null);
  const [wakeWindowExpired, setWakeWindowExpired] = useState(false);
  /**
   * The `@1` refusal, if one has been given, TOGETHER with the connection it
   * was given on.
   *
   * The generation is the whole of what makes this safe to latch. The refusal
   * is a property of the negotiated line, so it holds for as long as that
   * connection does - but a reader upgrading their host does not remount this
   * tile. `BrowserSessionsHostProvider` keeps its children, the coordinator
   * patches lifecycle and inventory in place, and `openSessionsSubscription`
   * re-declares its params against whatever major the new incarnation serves.
   * An unscoped latch would therefore survive the upgrade it asked for and go
   * on showing "Update it" over a host that had just been updated, with no way
   * out but recreating the tile.
   *
   * The generation identifies a connection ACROSS COORDINATOR REPLACEMENT, not
   * only within one coordinator's life, and this tile depends on that stronger
   * property. The coordinator itself is disposed and rebuilt under the same key
   * whenever the host's authenticated directory identity drops - a local host
   * restarting is exactly that - while this tile stays mounted holding the old
   * one's answer. `allocateConnectionGeneration` is renderer-wide so the
   * replacement's first connection cannot reuse the number that answer carries;
   * a per-coordinator counter would restart and collide with it precisely.
   *
   * Kept as state rather than cleared by an effect because the answer is
   * derived: a latch from an older connection is simply not this connection's
   * answer. Writing it monotonically is what keeps a rejection that was in
   * flight across the reconnect from displacing a newer one.
   */
  const [attachRefusal, setAttachRefusal] = useState<{
    readonly reason: string;
    readonly generation: number;
  } | null>(null);
  const connectionGeneration = sessions.connectionGeneration;
  const attachUnsupportedReason =
    attachRefusal !== null && attachRefusal.generation === connectionGeneration
      ? attachRefusal.reason
      : null;
  /**
   * "Attach this tab on MY window's route." The host elects native routes per
   * scope AND window, so without this the tab is woken onto whichever route is
   * the scope's default and the reader watches it appear in the other window.
   *
   * Fire-and-forget for every outcome the HOST can produce, and that is the
   * whole design rather than missing error handling: the screencast
   * subscription behind the peek branch is still what WAKES the tab, and this
   * only names the window that asked. So a rejection (the tab is bound in
   * another window, the session is closing) and a timeout both leave the tile
   * rendering exactly what it renders without it, and neither is worth a retry
   * - the reader's own next activation is the retry.
   *
   * Exactly one refusal is not like that, and it is not the host's: see the
   * catch. Everything above rests on "the tile renders the same either way",
   * and that premise is what fails there.
   */
  const sendAttachTab = useCallback(() => {
    const sentOnGeneration = connectionGeneration;
    void attachTab(props.node.tabId).catch((error: unknown) => {
      // The one refusal that is NOT what the note above describes. Everything
      // the note says holds for a host's own rejection - it is transient, the
      // next activation is the retry, and the tile renders the same either
      // way. This one comes from the client's own compatibility bridge, is
      // identical for every tab and every retry, and the tile CANNOT render
      // the same either way: a `@1` line reports no window binding for any
      // tab, so the reconnect wait it falls into has nothing to wait for and
      // the reader is left cycling "Reconnecting" and "Reopen tab" over a
      // host that simply needs updating.
      if (!isBrowserSessionsV1NoWindowBindingRefusal(error)) return;
      // Stamped with the generation this attach was SENT on, not the one
      // current when it was refused: the point is to recognise an answer that
      // belongs to a connection that has since been replaced.
      //
      // Monotonic, through a functional update rather than a read of the
      // current generation, which would be stale in this closure anyway. Two
      // attaches can be outstanding across a reconnect, and the older one's
      // rejection routinely lands last - so "keep the newer answer" is the
      // rule, and it is decided against whatever is stored rather than
      // against a captured value.
      setAttachRefusal((previous) =>
        previous !== null && previous.generation >= sentOnGeneration
          ? previous
          : { reason: error.message, generation: sentOnGeneration },
      );
    });
  }, [attachTab, props.node.tabId, connectionGeneration]);
  /**
   * The exact opposite of `sendAttachTab` in how its outcome is handled, for
   * the reason stated on the note: this one is a press, so the rejection is
   * the reader's answer and is returned to them rather than swallowed.
   */
  const sendMoveTab = useCallback(
    () => moveTab(props.node.tabId),
    [moveTab, props.node.tabId],
  );
  /**
   * The wake sends the hint first, so it precedes the peek branch the two
   * `setState`s below are about to mount - the same ordering the activation
   * layout effect buys on the mount path.
   *
   * The restart survives every ack outcome only because `attachTab` cannot
   * throw SYNCHRONOUSLY: the coordinator wraps its send in try/catch and hands
   * back a rejected promise when the stream is not live, and the
   * no-coordinator stub returns `Promise.reject`. Nothing sits between this
   * call and `setWakeRequestedAt`, so a future `attachTab` that threw on the
   * calling stack would eat the reader's restart.
   */
  const requestWake = useCallback(() => {
    sendAttachTab();
    setWakeRequestedAt(Date.now());
    setWakeWindowExpired(false);
  }, [sendAttachTab]);
  useEffect(() => {
    if (wakeRequestedAt === null) return;
    const remaining =
      BROWSER_TAB_REBIND_DEADLINE_MS - (Date.now() - wakeRequestedAt);
    const timer = setTimeout(
      () => {
        setWakeWindowExpired(true);
      },
      Math.max(remaining, 0),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [wakeRequestedAt]);
  // Edge-triggered through a ref holding the tab it last asked for: once per
  // activation is the contract, so a re-render, a rejected ack, a timed-out
  // ack and a `wakeRequested` flip must all send nothing more. The predicate
  // going false clears it, which is what makes a later activation - a
  // reconnect, a reader coming back to a concealed tab - a fresh ask. Keyed to
  // the tab id rather than a bare flag because the effect also re-runs when
  // `props.node.tabId` changes underneath a predicate that stayed true, and a
  // flag would swallow the NEW tab's ask and leave the tile waiting on a
  // binding it never requested. Unreachable on the canvas, where a tab change
  // remounts, and reachable as soon as the Start Page panel renders this body
  // with a store that re-keys refs in place.
  const wakeActive =
    binding === null && wakeRequestedAt !== null && !wakeWindowExpired;
  const wakeExpired =
    binding === null && wakeRequestedAt !== null && wakeWindowExpired;
  const canWake = canWakeBrowserTab(props.opening, recoveryActive);
  const { suppressRemoteTabAttach, remoteWakeStatus } =
    useRemoteDormantSessionWake({
      sessions,
      session,
      tab,
      tabId: props.node.tabId,
      visible: canWake && props.visible,
      hostReachable: reachability.status !== "unreachable",
      binding,
      wakeActive,
      wakeExpired,
    });
  const attachRequestedTabIdRef = useRef<string | null>(null);
  const shouldRequestAttach =
    canWake &&
    shouldRequestTabAttach({
      canMaterializeElectron: sessions.canMaterializeElectron,
      inventoryReady: sessions.inventoryReady,
      visible: props.visible,
      session,
      tab,
      binding,
      desktopWindowId,
      remoteDesktopAcceptance: sessions.remoteDesktopAcceptance,
      hostReachable: reachability.status !== "unreachable",
      attachUnsupported: attachUnsupportedReason !== null,
      suppressRemoteTabAttach,
    });
  // A LAYOUT effect, and that one word is the whole ordering guarantee.
  //
  // On the activation this effect exists for - a dormant tab, in the window
  // that is not the scope's default route - the surface renders the peek
  // branch, and the peek tile's screencast subscription is what funnels the
  // tab into the host's `ensureTabAttached`. That subscribe is a PASSIVE
  // effect in a child, and React flushes every layout effect of a commit
  // before any passive effect of that commit, so asking here beats the wake
  // there on both the mount path and the reveal path. Passive would lose:
  // passive effects flush child-first, the wake would reach the host with no
  // window named, the host would elect the default route, and the hint that
  // followed would be answered "bound in another window" - leaving window B
  // showing "Open in your other window" for a tab it had just asked for.
  //
  // Load-bearing because the host rejects and never relocates: an attach that
  // arrives after the binding exists elsewhere cannot move it back, so the
  // only fix is to arrive first. The two frames still travel on different
  // streams (`browser.sessions` and `browser.screencast`), so this buys ISSUE
  // order, not host-side arrival order; the host is what closes the remainder.
  useLayoutEffect(() => {
    if (!shouldRequestAttach) {
      attachRequestedTabIdRef.current = null;
      return;
    }
    if (attachRequestedTabIdRef.current === props.node.tabId) return;
    attachRequestedTabIdRef.current = props.node.tabId;
    sendAttachTab();
  }, [props.node.tabId, sendAttachTab, shouldRequestAttach]);

  const onRequestClose = props.onRequestClose;
  useEffect(() => {
    if (session !== undefined && tab !== undefined) return;
    if (sessions.lifecycle !== "live" || !sessions.inventoryReady) return;
    // Belt-and-braces guard, not the primary gate: the coordinator's own
    // "live" lifecycle is sourced from its stream and can lag the
    // directory's faster reachability signal, so a host that just went
    // unreachable could still read `lifecycle: "live"` here for one tick
    // with stale/emptied `items`. Without this, that window could close a
    // tile that must go dormant instead. `unreachable` alone
    // decides it - `busy` stays reachable and must not gate self-close.
    if (reachability.status === "unreachable") return;
    // The tab is genuinely gone, not merely dormant - free its cached frame
    // along with closing the tile so a future tab reusing this instance id
    // never starts from a stale image.
    clearLastBrowserPeekFrame(browserPeekFrameKey(props.node));
    // The tab disappeared from the host's inventory; no person
    // closed this tile, so it must not claim a gesture.
    onRequestClose("automatic");
  }, [
    onRequestClose,
    sessions.inventoryReady,
    session,
    sessions.lifecycle,
    tab,
    reachability.status,
    props.node,
  ]);

  return (
    <div className="flex h-full w-full min-h-0 flex-col">
      {/* A desktop on another machine shows where the tab went in the tile
          itself (ruled 7 Dec), so the note is for every other client. */}
      {demotionNote.visible &&
      !onRemoteDesktop(
        desktopWindowId,
        sessions.canMaterializeElectron,
        sessions.remoteDesktopAcceptance,
      ) ? (
        <BrowserRuntimeDemotionNote
          hostLabel={reachability.hostLabel}
          onDismiss={demotionNote.dismiss}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <BrowserTabTileSurface
          {...props}
          session={session}
          tab={tab}
          binding={binding}
          inventoryReady={sessions.inventoryReady}
          hostUnreachable={reachability.status === "unreachable"}
          hostLabel={reachability.hostLabel}
          frameGeneration={frameGeneration}
          recoveryActive={recoveryActive}
          onCrashRecoveryChange={onCrashRecoveryChange}
          canMaterializeElectron={sessions.canMaterializeElectron}
          supportsNativeBrowserShape={
            sessions.supportsNativeBrowserShape === true
          }
          desktopWindowId={desktopWindowId}
          remoteDesktopAcceptance={sessions.remoteDesktopAcceptance}
          reopenTabHere={sessions.reopenTabHere}
          wakeRequested={wakeActive}
          wakeExpired={wakeExpired}
          onRequestWake={requestWake}
          onShowHere={sendMoveTab}
          attachUnsupportedReason={attachUnsupportedReason}
          remoteDesktopPlacementPending={sessions.remoteDesktopPlacementPending}
          remoteWakeStatus={remoteWakeStatus}
        />
      </div>
    </div>
  );
}
