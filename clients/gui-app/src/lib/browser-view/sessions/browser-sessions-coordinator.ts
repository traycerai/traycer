import {
  refuseGuestTransport,
  CONNECTOR_GUEST_REFUSAL,
  guestVisibleUrl,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import type { StreamContinuity } from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  BrowserViewportIntent,
  BrowserViewportState,
  BrowserViewportGeometry,
} from "@traycer/protocol/host/browser/viewport";
import type {
  BrowserOpenedTab,
  BrowserSessionInfo,
  BrowserSessionsUxClientFrame,
  BrowserSessionsUxServerFrame,
  BrowserTabPreview,
  RemoteDesktopRefusalReason,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserSessionsLifecycle,
  BrowserViewBridge,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import {
  browserSessionsStreamKeyId,
  isBrowserSessionsWindowCapRefusal,
} from "@traycer-clients/shared/platform/browser-view";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import {
  logBrowserOpenSpan,
  recordProvisioningReceipt,
  forgetProvisioningReceipt,
} from "@/lib/browser-view/sessions/browser-open-perf";
import { appLogger, describeLogError } from "@/lib/logger";
import { surfaceHostOpenedTab } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { browserSessionsReducer } from "@/lib/browser-view/sessions/browser-sessions-stream";
import { recordIndependentPageOpenedTab } from "@/lib/browser-view/sessions/independent-page-open-registry";
import {
  forgetHandoffTokensForSession,
  recordHandoffToken,
} from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import {
  openBrowserSessionsSession,
  type BrowserSessionsSession,
  type BrowserSessionsStatus,
} from "@/lib/browser-view/sessions/browser-sessions-session";
import {
  publishElectronTabBinding,
  removeOwnedElectronTabBinding,
  removeOwnedElectronTabBindings,
} from "@/lib/browser-view/sessions/electron-tab-directory";
import {
  applyPipCaption,
  applyPipHostLifecycle,
} from "@/lib/browser-view/pip/pip-store";

export interface PendingBrowserTabRequest {
  readonly requestId: string;
  readonly hostId: string;
  readonly scope: HostResourceScope;
  readonly requestedUrl: string;
  readonly clickedAt: number;
}

export interface PendingBrowserTabPresentation {
  readonly rebind: (opened: BrowserOpenedTab) => boolean;
  readonly remove: () => void;
}

export interface RemoteDesktopAcceptance {
  readonly desktopWindowId: string;
  readonly accepted: boolean;
  readonly refusalReason: RemoteDesktopRefusalReason | null;
}

export type BrowserOpenTabOnWindowOutcome = Extract<
  BrowserSessionsUxServerFrame,
  { readonly kind: "openTabOnWindowResult" }
>["result"];

export type BrowserReopenTabHereOutcome = Extract<
  BrowserSessionsUxServerFrame,
  { readonly kind: "reopenTabHereResult" }
>["result"];

export type BrowserReopenTabHere = (
  sessionId: string,
  tabId: string,
  targetWindowId: string | null,
) => Promise<BrowserReopenTabHereOutcome>;

export interface PreparedBrowserTabOpen extends PendingBrowserTabRequest {
  /** Null releases the caller on dismissal; an in-flight result is still cleaned up. */
  readonly send: () => Promise<BrowserOpenedTab | null>;
  readonly dismiss: () => void;
}

export interface BrowserSessionsState {
  readonly retryCrashedTab?: (
    sessionId: string,
    tabId: string,
    viewerId: string,
  ) => Promise<void>;
  readonly supportsNativeBrowserShape?: boolean;
  /** The host admits every viewer's input while an agent acts on a tab. */
  readonly supportsSharedAgentInput?: boolean;
  readonly viewports: Readonly<Partial<Record<string, BrowserViewportState>>>;
  readonly setViewport: (
    sessionId: string,
    tabId: string,
    intent: BrowserViewportIntent,
  ) => Promise<void>;
  readonly reportViewport: (input: {
    readonly sessionId: string;
    readonly tabId: string;
    readonly viewerId: string;
    readonly geometry: BrowserViewportGeometry & { readonly touch?: boolean };
    readonly claim: boolean;
  }) => void;
  readonly hostId: string | null;
  readonly lifecycle: BrowserSessionsLifecycle;
  /** True only after the current stream incarnation supplied its full snapshot. */
  readonly inventoryReady: boolean;
  /**
   * Can THIS client put a native Electron tab on this coordinator's host?
   * See {@link canMaterializeElectronTab} - surfaces read it to decide whether
   * a native branch is reachable for them at all, rather than inferring one
   * from host-side facts that describe some other client's window.
   */
  readonly canMaterializeElectron: boolean;
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
  readonly remoteDesktopPlacementPending: boolean;
  /**
   * Which established connection this state belongs to, allocated from a
   * RENDERER-WIDE counter ({@link allocateConnectionGeneration}). `0` means no
   * connection has been established yet and is strictly below every allocated
   * value.
   *
   * A connection is the unit a per-connection ANSWER is valid for, and until
   * now nothing named it. `lifecycle` cannot stand in - it returns to the same
   * `"live"` string - and neither can the negotiated `SchemaVersion`, because a
   * reconnect to the SAME version is still a new connection whose answers are
   * freshly given: a host restarted at its old build has forgotten every
   * refusal it issued, and a client still holding one is holding a fact about
   * a socket that no longer exists.
   *
   * A reader that latches a refusal stores this alongside it and compares
   * before believing it again, which is both halves of the problem at once -
   * the latch is dropped when the connection is replaced, and a rejection that
   * was in flight ACROSS that replacement is recognisable as the old
   * connection's rather than the new one's. Both readings rest on allocation
   * order being process-wide time order, which is why the counter is not
   * per-coordinator.
   */
  readonly connectionGeneration: number;
  readonly items: readonly BrowserSessionInfo[];
  readonly errorMessage: string | null;
  readonly retry: () => void;
  /**
   * Resolves with the tab the host produced. A non-null `handoffToken` is
   * recorded for the screencast that will watch the tab from this client
   * (see `screencast-handoff-tokens`); callers need only the identity.
   */
  readonly openTab: (
    sessionId: string | null,
    url: string,
  ) => Promise<BrowserOpenedTab>;
  readonly openTabOnWindow: (
    sessionId: string | null,
    tabId: string | null,
    url: string,
    desktopWindowId: string,
  ) => Promise<BrowserOpenTabOnWindowOutcome>;
  /**
   * Reopens a tab drawn on another device where this client can reach it;
   * `null` while the connection has not negotiated it (`browser.sessions@2.5`).
   */
  readonly reopenTabHere: BrowserReopenTabHere | null;
  /** Reserve presentation synchronously; send only after the canvas has opened it. */
  readonly prepareOpenTab: (
    url: string,
    presentation: PendingBrowserTabPresentation,
  ) => PreparedBrowserTabOpen;
  /** Reserve presentation synchronously; place on `desktopWindowId` when accepted. */
  readonly prepareOpenTabOnWindow: (
    tabId: string | null,
    url: string,
    desktopWindowId: string,
    presentation: PendingBrowserTabPresentation,
  ) => PreparedBrowserTabOpen;
  readonly closeTab: (sessionId: string, tabId: string) => Promise<void>;
  /**
   * "Attach this tab on MY window's route" - the electron-capable tile's ask
   * when it becomes visible with no local binding. Resolves on the host's
   * `actionAck` and rejects on a refusal (the tab is bound in another window,
   * the session is closing) or on {@link ATTACH_TAB_TIMEOUT_MS}.
   *
   * Nothing calls it yet; the tile does in the multi-window states step. It
   * lives here rather than on the stream client because the correlation - a
   * request id, a pending entry, a timeout - is the coordinator's job.
   */
  readonly attachTab: (tabId: string) => Promise<void>;
  /**
   * "Show this tab HERE" - the same ask for a tab whose native binding is
   * held by a route in ANOTHER window of this desktop, which `attachTab` is
   * refused for by construction (it rejects, never relocates). Resolves on the
   * host's `actionAck` and rejects with its reason on a refusal - an agent is
   * driving the tab, a birth is in flight, the session is closing - or on
   * {@link ATTACH_TAB_TIMEOUT_MS}.
   *
   * Unlike `attachTab` the caller SHOWS the outcome: it is a button press, so
   * a refusal is toasted and the button comes back. A resolve needs nothing -
   * the binding arrives through this window's ordinary `createElectronTab`
   * path, exactly as any other native birth does.
   */
  readonly moveTab: (tabId: string) => Promise<void>;
}

/**
 * One inventory - an epic's, or the device's `independent` one - keyed by
 * {scope, host, authenticated owner}. The registry is module-global because
 * several React surfaces (the canvas tiles, the sidebar, the PiP bridge)
 * subscribe to the same stream and must not each open one - consumers refcount
 * into a single coordinator. Two scopes on one host and identity are two
 * inventories and therefore two streams; that is the point of the key.
 *
 * On the desktop the SOCKET is not here: main owns it, and this coordinator
 * holds the UX projection of it (browser-security-hardening H10). What the
 * coordinator kept is exactly what it is for - which streams should exist, the
 * session inventory it renders, and the user-initiated tab requests with the
 * request correlation they need.
 */
export interface BrowserSessionsOwner {
  readonly hostId: string;
  readonly identityKey: string;
}

export interface BrowserSessionsCoordinatorRuntime {
  readonly deployment?: { readonly authnBaseUrl: string } | null;
  readonly browserView: BrowserViewBridge | null;
  /**
   * The signed-in user this stream is opened for. Not sent to main, which
   * reads it from the desktop auth session it owns; it only decides whether
   * asking is worth an IPC. `null` until the request context resolves - the
   * coordinator exists, and restarts when the identity arrives.
   */
  readonly userId: string | null;
  /**
   * THIS machine's host id, or null on a shell with no local host. A UX gate
   * only: the Electron lifecycle election runs in main (H10), which declares
   * its own id, so this decides whether a surface may offer a native branch at
   * all rather than what the host elects.
   */
  readonly localHostId: string | null;
  /**
   * The retained Epic surface this consumer can present a host-opened tab in.
   * Null for app-global consumers (for example the command palette) which can
   * use the coordinator but do not own a canvas destination.
   */
  readonly presentation: BrowserSessionsPresentation | null;
  /**
   * Router-bound nested-focus commit supplied by this React consumer. The
   * coordinator is shared outside React, so server-pushed foreground tabs use
   * the callback paired with the selected presenter instead of reaching for a
   * module-global router.
   */
  readonly navigateNested: NavigateNestedFocus;
  readonly openTransport: (hostId: string) => DurableStreamTransport;
}

interface BrowserSessionsPresentation {
  readonly viewTabId: string;
  readonly visible: boolean;
  readonly focused: boolean;
}

interface BrowserSessionsPresenter {
  readonly viewTabId: string;
  readonly navigateNested: NavigateNestedFocus;
}

/**
 * Resource ownership and presentation ownership are deliberately separate.
 * The first coordinator consumer owns the stream/browserView until release,
 * but a host push belongs in the currently focused retained Epic surface.
 * Falling back focused -> visible -> retained preserves hidden-Epic surfacing
 * when no surface is currently presented without letting insertion order pick
 * a background duplicate while a focused one exists.
 */
function selectBrowserSessionsPresenters(
  runtimes: ReadonlyMap<symbol, BrowserSessionsCoordinatorRuntime>,
): readonly BrowserSessionsPresenter[] {
  const byViewTabId = new Map<
    string,
    { readonly presenter: BrowserSessionsPresenter; readonly priority: number }
  >();
  for (const candidate of runtimes.values()) {
    const presentation = candidate.presentation;
    if (presentation === null) continue;
    const presenter = {
      viewTabId: presentation.viewTabId,
      navigateNested: candidate.navigateNested,
    };
    // Focused beats merely visible beats hidden - as a chain, because a
    // nested ternary is the one shape the lint config refuses.
    let priority = 2;
    if (presentation.focused) priority = 0;
    else if (presentation.visible) priority = 1;
    const previous = byViewTabId.get(presentation.viewTabId);
    if (previous === undefined || priority < previous.priority) {
      byViewTabId.set(presentation.viewTabId, { presenter, priority });
    }
  }
  return [...byViewTabId.values()]
    .sort((left, right) => left.priority - right.priority)
    .map(({ presenter }) => presenter);
}

/**
 * Can this client materialize an Electron tab on `hostId`?
 *
 * The client half of the host's `isCoLocatedLifecycleCandidate`: a native
 * `browserView` bridge to place the tab in, and a host that is THIS machine's
 * own - the host refuses the lifecycle election otherwise, and the transport
 * vantage it actually decides on (`local-ws`) is exactly the one a client in
 * that position reaches it over. A GUI attached to a remote host is a pure
 * viewer, however capable its own shell is.
 *
 * Deliberately NOT gated on the stream handshake having completed:
 * `electronTabLifecycleReady` is per connection, and a surface asking whether
 * a native branch exists for it at all is asking a durable question. The
 * per-connection half it would add is `inventoryReady`, which every such
 * surface already reads.
 */
function canMaterializeElectronTab(
  runtime: BrowserSessionsCoordinatorRuntime,
  hostId: string,
  remoteDesktopAcceptance: RemoteDesktopAcceptance | null,
): boolean {
  return (
    runtime.browserView !== null &&
    (runtime.localHostId === hostId ||
      remoteDesktopAcceptance?.accepted === true)
  );
}

function resolveStatusPlacement(args: {
  readonly previousAcceptance: RemoteDesktopAcceptance | null;
  readonly next: BrowserSessionsLifecycle;
  readonly wasLive: boolean;
  readonly continuity: StreamContinuity;
  readonly remoteDesktopPlacementPending: boolean;
}): {
  readonly remoteDesktopAcceptance: RemoteDesktopAcceptance | null;
  readonly remoteDesktopPlacementPending: boolean;
} {
  const remoteDesktopAcceptance =
    args.next === "live" && (!args.wasLive || args.continuity === "continued")
      ? args.previousAcceptance
      : null;
  if (args.next === "connecting") {
    return {
      remoteDesktopAcceptance,
      remoteDesktopPlacementPending: args.remoteDesktopPlacementPending,
    };
  }
  return {
    remoteDesktopAcceptance,
    remoteDesktopPlacementPending:
      args.next === "live" &&
      remoteDesktopAcceptance === null &&
      args.remoteDesktopPlacementPending,
  };
}

/**
 * Numbers every connection this RENDERER establishes, across every coordinator
 * and every host.
 *
 * Deliberately module-scoped rather than a field on the coordinator, and that
 * is the whole correctness argument. A coordinator is disposed and recreated
 * under the same key while its consumers stay mounted - `use-browser-sessions`
 * drops `owner` the moment the host's authenticated directory identity does,
 * which a local host restarting is, and the acquire effect's cleanup releases
 * the last consumer and disposes the instance. A per-coordinator counter
 * restarts at 0 there, so the replacement's FIRST connection is generation 1 -
 * exactly the number a refusal latched on the previous coordinator's first
 * connection is already holding. The stale answer would then match a fresh
 * connection precisely, which is the one case the generation exists to catch,
 * and neither the equality compare nor the monotonic write would notice: the
 * numbers are equal, not older.
 *
 * Monotonic for the life of the renderer, so a comparison never has to know
 * which coordinator - or which host - produced either side.
 */
let nextConnectionGeneration = 0;

function allocateConnectionGeneration(): number {
  nextConnectionGeneration += 1;
  return nextConnectionGeneration;
}

/** One outstanding request/response pair, keyed by its `requestId`. */
type PendingRequest<T> = {
  readonly resolve: (result: T) => void;
  readonly reject: (error: Error) => void;
};
type PendingRequests<T> = Map<string, PendingRequest<T>>;

interface BrowserSessionsCoordinator {
  readonly owner: BrowserSessionsOwner;
  readonly scope: HostResourceScope;
  state: BrowserSessionsState;
  /**
   * Whether {@link retryFailedCoordinators} has already re-asked this
   * coordinator since it last entered `failed`. It is what bounds that sweep -
   * see its docblock for why the release edge can no longer bound itself.
   *
   * Cleared when the stream reaches `live`, which is the only real progress:
   * it actually opened, so the next failure is a NEW episode and earns a fresh
   * re-ask. A coordinator that fails, is re-asked, and fails again is left
   * alone until something other than the sweep moves it.
   *
   * Deliberately NOT "left `failed`". A retry publishes `connecting` on its
   * way out and main forwards that as a status like any other, so clearing on
   * it would hand the flag back once per ATTEMPT - which is once per sweep,
   * leaving the sweep able to feed itself exactly as before the bound.
   * `reconnecting` needs no arm of its own: it is only reachable from `live`,
   * which has already cleared this.
   */
  sweptSinceFailure: boolean;
  /**
   * Snapshot-only capture of one tab on this coordinator's host, for a chat
   * pinned to ANOTHER host. It hangs off the coordinator
   * rather than off `BrowserSessionsState` because only the mention picker
   * calls it, keyed by coordinator.
   */
  captureTabPreview: (tabId: string) => Promise<BrowserTabPreview>;
  /** See {@link BrowserSessionsSession.askMainAgain}. */
  askMainAgain: () => void;
  upsertConsumer: (
    consumerId: symbol,
    runtime: BrowserSessionsCoordinatorRuntime,
  ) => void;
  release: (consumerId: symbol) => number;
  dispose: () => void;
}

const browserSessionsCoordinators = new Map<
  string,
  BrowserSessionsCoordinator
>();
const browserSessionsCoordinatorListeners = new Map<string, Set<() => void>>();
/**
 * Listeners on the REGISTRY rather than one coordinator: the mention picker
 * aggregates every host whose browser surfaces are open in this epic, so it
 * has to hear a coordinator appearing or disappearing too, not just a frame
 * on a key it already knows.
 */
const browserSessionsRegistryListeners = new Set<() => void>();

/**
 * The registry key every consumer acquires by: the stream key's own encoding,
 * computed BY that encoder rather than re-spelled here.
 *
 * `browserSessionsStreamKeyId` exists because main and the renderer used to
 * spell this separately, and a third spelling would reopen exactly the drift
 * it closed - a coordinator and the main-process stream it drives have to be
 * named identically on both sides of the desktop's IPC, and the encoding is
 * load-bearing (it flattens the scope, because `JSON.stringify` would
 * otherwise let two orderings of one scope literal become two keys).
 */
export function browserSessionsCoordinatorKey(
  scope: HostResourceScope,
  owner: BrowserSessionsOwner,
): string {
  return browserSessionsStreamKeyId({
    scope,
    hostId: owner.hostId,
    identityKey: owner.identityKey,
  });
}

export function hasBrowserSessionsCoordinator(key: string): boolean {
  return browserSessionsCoordinators.has(key);
}

/**
 * Bound on one `captureTabPreview`: a preview is a live screenshot of a tab
 * that may be dormant, wedged or gone, and the mention picker awaiting it has
 * no other way out.
 */
const TAB_PREVIEW_TIMEOUT_MS = 5_000;

/**
 * Bound on one `attachTab` or `moveTab` ack.
 *
 * Closes share the bound: an unanswered mutation has an unknown outcome and
 * must leave the row retryable. Inventory absence cannot substitute for its ACK.
 * Long enough to cover a dormant tab's wake and a native guest's birth.
 *
 * A move is bounded by the same number for a stronger reason: a reader is
 * watching a disabled button, and the whole cost of a move that never answers
 * is that button never coming back.
 */
const ATTACH_TAB_TIMEOUT_MS = 10_000;

export function browserSessionsCoordinatorState(
  key: string | null,
): BrowserSessionsState | null {
  if (key === null) return null;
  return browserSessionsCoordinators.get(key)?.state ?? null;
}

export function upsertBrowserSessionsCoordinatorConsumer(
  key: string,
  consumerId: symbol,
  runtime: BrowserSessionsCoordinatorRuntime,
): void {
  browserSessionsCoordinators.get(key)?.upsertConsumer(consumerId, runtime);
}

export function acquireBrowserSessionsCoordinator(args: {
  readonly key: string;
  readonly consumerId: symbol;
  readonly scope: HostResourceScope;
  readonly owner: BrowserSessionsOwner;
  readonly runtime: BrowserSessionsCoordinatorRuntime;
  readonly createIfMissing: boolean;
}): () => void {
  let coordinator = browserSessionsCoordinators.get(args.key);
  if (coordinator === undefined) {
    if (!args.createIfMissing) return () => undefined;
    coordinator = createBrowserSessionsCoordinator(args);
    browserSessionsCoordinators.set(args.key, coordinator);
  } else {
    coordinator.upsertConsumer(args.consumerId, args.runtime);
  }
  notifyBrowserSessionsCoordinator(args.key);

  const acquired = coordinator;
  return () => {
    if (browserSessionsCoordinators.get(args.key) !== acquired) return;
    if (acquired.release(args.consumerId) !== 0) return;
    browserSessionsCoordinators.delete(args.key);
    acquired.dispose();
    notifyBrowserSessionsCoordinator(args.key);
    retryFailedCoordinators();
  };
}

/**
 * Re-asks every coordinator in this renderer whose stream FAILED, on the edge
 * a consumer release makes room on: this coordinator's stream just closed.
 *
 * The case is the desktop's per-window stream cap. A window already holding
 * its allowance of `browser.sessions` streams is refused a new one with a
 * terminal `failed`, and nothing revisits that on its own - the coordinator
 * stays mounted under its key, so a slot freeing later restarts nothing.
 * The Start Page's recovery streams can be what fill the window (one per
 * device a tombstone still names), and the coordinator refused is then a
 * visible one: the panel's, or a canvas tile's.
 *
 * Every failed coordinator is re-asked here, not only the cap-refused ones,
 * because a release genuinely frees a slot and any of them may now fit.
 *
 * This used to rest on "a release is a discrete gesture in the UI rather than
 * something a retry can produce, so the sweep cannot re-trigger itself however
 * the retries land". That is no longer true, in two ways that compose:
 *
 *   - The always-mounted tombstone recovery bridge reaches this edge on its
 *     own. `LANDING_BROWSER_RECOVERY_HOST_CAP`'s docblock says so outright: a
 *     release happens "when its tombstones drain, and, since the rotation
 *     below, also when it yields" - and a device YIELDS precisely by failing
 *     to answer, which is also what leaves its coordinator `failed`.
 *   - A `failed` lifecycle changes what consumers render (`browser-peek-tile`,
 *     `epic-browser-sidebar`, `switcher-browsers-list`), so a retry that fails
 *     again can unmount the consumer holding an acquisition - and that
 *     unmount's cleanup IS another release. The sweep then re-enters through
 *     React rather than through this call stack, which no reentrancy flag
 *     would catch.
 *
 * So the sweep can feed itself: exactly the failure
 * {@link retryCapRefusedCoordinators} refuses to risk - "two undialable hosts
 * would each free a slot the other's failure swept on, forever" - reached from
 * the other edge. Unbounded nested updates surface as React error #185
 * ("maximum update depth exceeded"), which takes the window down to the crash
 * card. A staging machine with three undialable remote devices hit #185
 * repeatedly and stopped once they were dialable again; that is the
 * correlation this was derived from, not an observed loop.
 *
 * `sweptSinceFailure` restores a bound without narrowing what a release may
 * revive: each coordinator is re-asked at most ONCE per failure episode, so a
 * chain is bounded by the number of failed coordinators, and only reaching
 * `live` re-arms one (see the field's docblock for why `connecting` must not).
 * Same shape as the cap-refused sweep's bound, for the same reason.
 *
 * Ordering: the released coordinator's close went to main before these opens
 * (`stop()` inside `dispose()` sends it), and main handles a renderer's
 * invokes in order, so the count the cap reads no longer includes it.
 */
function retryFailedCoordinators(): void {
  for (const coordinator of [...browserSessionsCoordinators.values()]) {
    if (coordinator.state.lifecycle !== "failed") continue;
    if (coordinator.sweptSinceFailure) continue;
    // Set BEFORE the retry: `retry()` restarts a stream and is free to publish
    // synchronously, including a fresh `failed`, and a re-ask that has not yet
    // recorded itself would be eligible all over again.
    coordinator.sweptSinceFailure = true;
    coordinator.state.retry();
  }
  askMainAgainForAll();
}

/**
 * Offers main each stream this renderer holds itself. After the retries: a
 * failed coordinator shows nothing, so it has first claim on a freed place.
 */
function askMainAgainForAll(): void {
  for (const coordinator of [...browserSessionsCoordinators.values()]) {
    coordinator.askMainAgain();
  }
}

/**
 * Re-asks the coordinators the CAP turned away, on the other edge a slot
 * frees on: a stream main had already admitted has just failed to open.
 *
 * Main answers a cap refusal before it creates a stream, so a refusal frees
 * nothing. Every other `failed` comes from a stream main registered and is
 * now dropping (`BrowserSessionsStream.failToOpen`), and that stream was
 * counting against the window from the moment it recorded its identity -
 * before the directory read whose failure lands here. So its removal hands a
 * place back with no React consumer having been released, and without this
 * nothing in the renderer would notice: a visible coordinator refused by the
 * cap stayed failed until some unrelated provider happened to unmount.
 *
 * Only the CAP-REFUSED are re-asked, and that is what keeps this terminating.
 * A retry that is refused again reports the cap message, which sweeps nothing;
 * a retry that fails for any other reason has itself freed the place it took,
 * so sweeping again is answering a second real edge. Either way a coordinator
 * leaves the cap-refused set the first time it is re-asked and never returns
 * to it within one chain, so the chain is bounded by the number of refused
 * coordinators. Re-asking every failed coordinator instead would spin: two
 * undialable hosts would each free a slot the other's failure swept on,
 * forever.
 */
function retryCapRefusedCoordinators(): void {
  // Materialized first: `retry()` restarts a stream, and a restart is free to
  // publish synchronously into whatever this iteration would visit next.
  for (const coordinator of [...browserSessionsCoordinators.values()]) {
    if (coordinator.state.lifecycle !== "failed") continue;
    if (!isBrowserSessionsWindowCapRefusal(coordinator.state.errorMessage)) {
      continue;
    }
    coordinator.state.retry();
  }
  askMainAgainForAll();
}

export function subscribeToBrowserSessionsCoordinator(
  key: string | null,
  listener: () => void,
): () => void {
  if (key === null) return () => undefined;
  let listeners = browserSessionsCoordinatorListeners.get(key);
  if (listeners === undefined) {
    listeners = new Set();
    browserSessionsCoordinatorListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = browserSessionsCoordinatorListeners.get(key);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) browserSessionsCoordinatorListeners.delete(key);
  };
}

function notifyBrowserSessionsCoordinator(key: string): void {
  browserSessionsCoordinatorListeners
    .get(key)
    ?.forEach((listener) => listener());
  browserSessionsRegistryListeners.forEach((listener) => listener());
}

/** One live coordinator, addressed by the registry key that reaches it. */
export interface BrowserSessionsCoordinatorEntry {
  readonly key: string;
  readonly state: BrowserSessionsState;
}

/**
 * Every live coordinator for `epicId`, in registry (insertion) order.
 *
 * Epic-scoped by name and by narrow: an `independent` coordinator belongs to no
 * epic, so it is not "every coordinator that happens to be open" - it is the
 * ones this epic's surfaces may read.
 */
export function browserSessionsCoordinatorsForEpic(
  epicId: string,
): readonly BrowserSessionsCoordinatorEntry[] {
  const out: BrowserSessionsCoordinatorEntry[] = [];
  browserSessionsCoordinators.forEach((coordinator, key) => {
    if (
      coordinator.scope.kind === "epic" &&
      coordinator.scope.epicId === epicId
    )
      out.push({ key, state: coordinator.state });
  });
  return out;
}

/** One live EPIC-scoped coordinator, with the epic it belongs to. */
export interface BrowserSessionsEpicCoordinatorEntry extends BrowserSessionsCoordinatorEntry {
  readonly epicId: string;
}

/**
 * Every live EPIC-scoped coordinator, whatever epic it belongs to, in registry
 * (insertion) order.
 *
 *
 * READ-ONLY, and that is the whole contract: acquiring a coordinator opens a
 * `browser.sessions` stream on a host, and a page that lists browsers must not
 * be the reason one exists. What this returns is the coordinators some OTHER
 * surface has already opened - a task whose canvas is mounted in this window.
 *
 * `independent` coordinators are skipped for the same reason they are skipped
 * above: a Start Page browser session belongs to the device rather than to any
 * task, so it has no task to be listed under.
 */
export function browserSessionsCoordinatorEntries(): readonly BrowserSessionsEpicCoordinatorEntry[] {
  const out: BrowserSessionsEpicCoordinatorEntry[] = [];
  browserSessionsCoordinators.forEach((coordinator, key) => {
    if (coordinator.scope.kind !== "epic") return;
    out.push({
      key,
      epicId: coordinator.scope.epicId,
      state: coordinator.state,
    });
  });
  return out;
}

/**
 * The live session with this id on ANY host whose EPIC-scoped coordinator is
 * open, or `null`.
 *
 * Composer chips (browser-tab mentions, annotation cards) carry a
 * `sessionId`/`tabId` and no host, and they render inside a chat tile that is
 * bound to ONE host's sessions stream. Session ids are host-minted uuids, so
 * scanning the registry cannot resolve the wrong session by collision.
 *
 * Independent coordinators are skipped, and that is a SCOPE decision rather
 * than a collision one - the two arguments are different, and only the first
 * is answered by uuids. A Start Page browser session belongs to the device,
 * not to any task: agent visibility is derived from the chat's epic on the
 * host, so an independent session is invisible to an agent by construction,
 * and the GUI's epic surfaces should not be the seam that hands one back. A
 * chip cannot name a session the user never put in a task.
 */
export function browserSessionAcrossCoordinators(
  sessionId: string,
): BrowserSessionInfo | null {
  for (const coordinator of browserSessionsCoordinators.values()) {
    if (coordinator.scope.kind !== "epic") continue;
    const session = coordinator.state.items.find(
      (item) => item.sessionId === sessionId,
    );
    if (session !== undefined) return session;
  }
  return null;
}

/** As {@link browserSessionAcrossCoordinators}, for the session holding `tabId`. */
export function browserSessionOfTabAcrossCoordinators(
  tabId: string,
): BrowserSessionInfo | null {
  for (const coordinator of browserSessionsCoordinators.values()) {
    if (coordinator.scope.kind !== "epic") continue;
    const session = coordinator.state.items.find((item) =>
      item.tabs.some((tab) => tab.tabId === tabId),
    );
    if (session !== undefined) return session;
  }
  return null;
}

/**
 * Requests one snapshot preview over the named coordinator's stream. Rejects
 * when that coordinator is gone or its stream is not live.
 */
export function captureBrowserTabPreview(
  key: string,
  tabId: string,
): Promise<BrowserTabPreview> {
  const coordinator = browserSessionsCoordinators.get(key);
  if (coordinator === undefined) {
    return Promise.reject(new Error("Browser sessions stream is not ready."));
  }
  return coordinator.captureTabPreview(tabId);
}

export function subscribeToBrowserSessionsCoordinators(
  listener: () => void,
): () => void {
  browserSessionsRegistryListeners.add(listener);
  return () => {
    browserSessionsRegistryListeners.delete(listener);
  };
}

function createBrowserSessionsCoordinator(args: {
  readonly key: string;
  readonly consumerId: symbol;
  readonly scope: HostResourceScope;
  readonly owner: BrowserSessionsOwner;
  readonly runtime: BrowserSessionsCoordinatorRuntime;
}): BrowserSessionsCoordinator {
  const pendingCloses: PendingRequests<void> = new Map();
  const pendingAttaches: PendingRequests<void> = new Map();
  const pendingCrashRetries = new Map<
    string,
    PendingRequest<void> & {
      retry?: { readonly key: string; readonly promise: Promise<void> };
    }
  >();
  const pendingMoves: PendingRequests<void> = new Map();
  const pendingViewports: PendingRequests<void> = new Map();
  const pendingOpens: PendingRequests<BrowserOpenedTab> = new Map();
  const pendingOpensOnWindow: PendingRequests<BrowserOpenTabOnWindowOutcome> =
    new Map();
  const pendingReopens: PendingRequests<BrowserReopenTabHereOutcome> =
    new Map();
  const pendingPreviews: PendingRequests<BrowserTabPreview> = new Map();
  // Request-only overlay. Publishing it through state would wake inventory consumers.
  const pendingPresentations = new Map<string, () => void>();
  const runtimes = new Map<symbol, BrowserSessionsCoordinatorRuntime>([
    [args.consumerId, args.runtime],
  ]);
  const tabBindingOwner = Symbol("browser-sessions-tabs");
  let activeConsumerId: symbol | null = args.consumerId;
  let runtime = args.runtime;
  let session: BrowserSessionsSession | null = null;
  let lifecycle: BrowserSessionsLifecycle = "connecting";
  let heldLiveCycle = false;
  let disposed = false;

  const publish = (state: BrowserSessionsState): void => {
    if (disposed) return;
    coordinator.state = state;
    notifyBrowserSessionsCoordinator(args.key);
  };

  const patchState = (
    patch: Partial<
      Pick<
        BrowserSessionsState,
        | "viewports"
        | "canMaterializeElectron"
        | "remoteDesktopAcceptance"
        | "remoteDesktopPlacementPending"
        | "supportsNativeBrowserShape"
        | "supportsSharedAgentInput"
        | "reopenTabHere"
        | "connectionGeneration"
        | "errorMessage"
        | "inventoryReady"
        | "items"
        | "lifecycle"
      >
    >,
  ): void => {
    publish({ ...coordinator.state, ...patch });
  };

  /**
   * Republishes the Electron capability after `runtime` was swapped. A
   * restart republishes it anyway, but not every change of `localHostId`
   * restarts the stream (see `runtimeChanged`): an own host that is no longer
   * published keeps its session.
   */
  const publishElectronCapability = (): void => {
    const capable = canMaterializeElectronTab(
      runtime,
      args.owner.hostId,
      coordinator.state.remoteDesktopAcceptance,
    );
    if (capable === coordinator.state.canMaterializeElectron) return;
    patchState({ canMaterializeElectron: capable });
  };

  /**
   * Sends one request frame and resolves on the answer that carries its
   * `requestId`. `timeoutMs` bounds the wait for a host that never answers at
   * all; a closed stream rejects every pending request through
   * `rejectPendingRequests` instead.
   */
  const sendRequestWithId = <T>(
    requestId: string,
    pending: PendingRequests<T>,
    timeoutMs: number | null,
    frame: (requestId: string) => BrowserSessionsUxClientFrame,
  ): Promise<T> => {
    const live = session;
    if (live === null || lifecycle !== "live") {
      return Promise.reject(new Error("Browser sessions stream is not ready."));
    }
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : window.setTimeout(() => {
              pending.delete(requestId);
              reject(new Error("Browser sessions request timed out."));
            }, timeoutMs);
      const settle = (): void => {
        pending.delete(requestId);
        if (timer !== null) window.clearTimeout(timer);
      };
      pending.set(requestId, {
        resolve: (result) => {
          settle();
          resolve(result);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      try {
        const request = frame(requestId);
        if (
          (request.kind === "openTab" || request.kind === "openTabOnWindow") &&
          refuseGuestTransport(request.url, runtime.deployment ?? null)
        ) {
          throw new Error(CONNECTOR_GUEST_REFUSAL);
        }
        live.send(request);
      } catch (error) {
        settle();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const sendRequest = <T>(
    pending: PendingRequests<T>,
    timeoutMs: number | null,
    frame: (requestId: string) => BrowserSessionsUxClientFrame,
  ): Promise<T> =>
    sendRequestWithId(crypto.randomUUID(), pending, timeoutMs, frame);

  const prepareOpenWith = (
    url: string,
    presentation: PendingBrowserTabPresentation,
    dispatchOpen: (requestId: string) => Promise<BrowserOpenedTab>,
  ): PreparedBrowserTabOpen => {
    const request: PendingBrowserTabRequest = {
      requestId: crypto.randomUUID(),
      hostId: args.owner.hostId,
      scope: args.scope,
      requestedUrl: guestVisibleUrl(url, runtime.deployment ?? null),
      clickedAt: performance.now(),
    };
    let dismissed = false;
    let result: Promise<BrowserOpenedTab | null> | null = null;
    let releaseDismissal: (() => void) | null = null;
    const dismissal = new Promise<null>((resolve) => {
      releaseDismissal = () => resolve(null);
    });
    pendingPresentations.set(request.requestId, presentation.remove);
    return {
      ...request,
      dismiss: () => {
        if (dismissed) return;
        dismissed = true;
        if (result === null) pendingPresentations.delete(request.requestId);
        releaseDismissal?.();
        presentation.remove();
      },
      send: () => {
        if (result !== null) return result;
        if (dismissed) {
          result = dismissal;
          return result;
        }
        if (!pendingPresentations.has(request.requestId)) {
          return Promise.reject(new Error("Browser sessions stream closed."));
        }
        const response = dispatchOpen(request.requestId).then(
          (opened) => {
            if (!pendingPresentations.has(request.requestId)) return opened;
            pendingPresentations.delete(request.requestId);
            if (dismissed || !presentation.rebind(opened)) {
              void closeTab(opened.sessionId, opened.tabId).catch(
                (error: unknown) => {
                  appLogger.warn("[browser] dismissed tab close failed", {
                    error: describeLogError(error),
                  });
                },
              );
            } else {
              logBrowserOpenSpan("click-to-real", request, request.clickedAt);
            }
            return opened;
          },
          (error: unknown) => {
            pendingPresentations.delete(request.requestId);
            presentation.remove();
            throw error;
          },
        );
        result = Promise.race([response, dismissal]);
        return result;
      },
    };
  };

  const prepareOpenTab: BrowserSessionsState["prepareOpenTab"] = (
    url,
    presentation,
  ) =>
    prepareOpenWith(url, presentation, (requestId) =>
      sendRequestWithId<BrowserOpenedTab>(
        requestId,
        pendingOpens,
        null,
        (id) => ({
          kind: "openTab",
          hasBinaryPayload: false,
          requestId: id,
          sessionId: null,
          url,
        }),
      ),
    );

  const prepareOpenTabOnWindow: BrowserSessionsState["prepareOpenTabOnWindow"] =
    (tabId, url, desktopWindowId, presentation) =>
      prepareOpenWith(url, presentation, async (requestId) => {
        const outcome = await sendRequestWithId<BrowserOpenTabOnWindowOutcome>(
          requestId,
          pendingOpensOnWindow,
          null,
          (id) => ({
            kind: "openTabOnWindow",
            hasBinaryPayload: false,
            requestId: id,
            sessionId: null,
            tabId,
            url,
            desktopWindowId,
          }),
        );
        if (!outcome.ok) throw new Error(outcome.reason);
        return outcome;
      });

  const closeTab = (sessionId: string, tabId: string): Promise<void> =>
    sendRequest(pendingCloses, ATTACH_TAB_TIMEOUT_MS, (requestId) => ({
      kind: "closeTab",
      hasBinaryPayload: false,
      requestId,
      sessionId,
      tabId,
    }));

  const attachTab = (tabId: string): Promise<void> =>
    sendRequest(pendingAttaches, ATTACH_TAB_TIMEOUT_MS, (requestId) => ({
      kind: "attachTab",
      hasBinaryPayload: false,
      requestId,
      tabId,
    }));

  const retryCrashedTab = (
    sessionId: string,
    tabId: string,
    viewerId: string,
  ): Promise<void> => {
    // Opening the tile and tapping Retry can refer to the same outstanding
    // request. Its ack, timeout or disconnect removes the entry.
    const key = JSON.stringify([sessionId, tabId, viewerId]);
    for (const { retry } of pendingCrashRetries.values()) {
      if (retry?.key === key) return retry.promise;
    }
    const requestId = crypto.randomUUID();
    const promise = sendRequestWithId<void>(
      requestId,
      pendingCrashRetries,
      ATTACH_TAB_TIMEOUT_MS,
      () => ({
        kind: "retryCrashedTab",
        hasBinaryPayload: false,
        requestId,
        sessionId,
        tabId,
        viewerId,
      }),
    );
    const pending = pendingCrashRetries.get(requestId);
    if (pending !== undefined) pending.retry = { key, promise };
    return promise;
  };

  const moveTab = (tabId: string): Promise<void> =>
    sendRequest(pendingMoves, ATTACH_TAB_TIMEOUT_MS, (requestId) => ({
      kind: "moveTab",
      hasBinaryPayload: false,
      requestId,
      tabId,
    }));

  const setViewport = (
    sessionId: string,
    tabId: string,
    intent: BrowserViewportIntent,
  ): Promise<void> =>
    sendRequest(pendingViewports, ATTACH_TAB_TIMEOUT_MS, (requestId) => ({
      kind: "setViewport",
      hasBinaryPayload: false,
      requestId,
      sessionId,
      tabId,
      intent,
    }));

  const reportViewport: BrowserSessionsState["reportViewport"] = (input) => {
    if (session === null || lifecycle !== "live") return;
    const { geometry, ...identity } = input;
    session.send({
      kind: "reportViewport",
      hasBinaryPayload: false,
      ...identity,
      ...geometry,
      touch: geometry.touch ?? false,
    });
    if (!input.claim || !coordinator.state.inventoryReady) return;
    // A deliberate open can restore a lost page. A passive measurement or
    // a reconnect must leave it parked until the person asks.
    const tab = coordinator.state.items
      .find((item) => item.sessionId === input.sessionId)
      ?.tabs.find((item) => item.tabId === input.tabId);
    if (tab?.status === "crashed") {
      void retryCrashedTab(input.sessionId, input.tabId, input.viewerId).catch(
        () => {
          // The crashed inventory keeps Retry available.
        },
      );
    }
  };

  const openTab = (
    sessionId: string | null,
    url: string,
  ): Promise<BrowserOpenedTab> =>
    sendRequest(pendingOpens, null, (requestId) => ({
      kind: "openTab",
      hasBinaryPayload: false,
      requestId,
      sessionId,
      url,
    }));

  const openTabOnWindow = (
    sessionId: string | null,
    tabId: string | null,
    url: string,
    desktopWindowId: string,
  ): Promise<BrowserOpenTabOnWindowOutcome> =>
    sendRequest(pendingOpensOnWindow, null, (requestId) => ({
      kind: "openTabOnWindow",
      hasBinaryPayload: false,
      requestId,
      sessionId,
      tabId,
      url,
      desktopWindowId,
    }));

  const reopenTabHere: BrowserReopenTabHere = (
    sessionId: string,
    tabId: string,
    targetWindowId: string | null,
  ): Promise<BrowserReopenTabHereOutcome> =>
    sendRequest(pendingReopens, null, (requestId) => ({
      kind: "reopenTabHere",
      hasBinaryPayload: false,
      requestId,
      sessionId,
      tabId,
      targetWindowId,
    }));

  const captureTabPreview = (tabId: string): Promise<BrowserTabPreview> =>
    sendRequest(pendingPreviews, TAB_PREVIEW_TIMEOUT_MS, (requestId) => ({
      kind: "captureTabPreview",
      hasBinaryPayload: false,
      requestId,
      tabId,
    }));

  const rejectEveryPendingRequest = (): void => {
    coordinator.state.items.forEach((item) =>
      forgetProvisioningReceipt(item.hostId, item.sessionId),
    );
    pendingPresentations.forEach((remove) => remove());
    pendingPresentations.clear();
    const closed = new Error("Browser sessions stream closed.");
    rejectPendingRequests(pendingCloses, closed);
    rejectPendingRequests(pendingAttaches, closed);
    rejectPendingRequests(pendingCrashRetries, closed);
    rejectPendingRequests(pendingMoves, closed);
    rejectPendingRequests(pendingViewports, closed);
    rejectPendingRequests(pendingOpens, closed);
    rejectPendingRequests(pendingOpensOnWindow, closed);
    rejectPendingRequests(pendingReopens, closed);
    rejectPendingRequests(pendingPreviews, closed);
  };

  const onStatus = (status: BrowserSessionsStatus): void => {
    const {
      lifecycle: next,
      errorMessage,
      continuity,
      remoteDesktopPlacementPending,
      supportsReopenTabHere,
      supportsNativeBrowserShape,
      supportsSharedAgentInput,
    } = status;
    const wasLive = lifecycle === "live" || heldLiveCycle;
    heldLiveCycle = false;
    lifecycle = next;
    // The PiP store is keyed by epic, and an `independent` stream has no epic
    // to key by. Nothing downstream would break on a sentinel; the store would
    // just grow a bucket no PiP surface ever reads.
    if (args.scope.kind === "epic") {
      applyPipHostLifecycle(args.scope.epicId, args.owner.hostId, next);
    }
    if (continuity === "held") {
      heldLiveCycle = wasLive;
      patchState({
        lifecycle: next,
        errorMessage,
        remoteDesktopPlacementPending,
      });
      return;
    }
    if (next !== "live" && wasLive) {
      rejectEveryPendingRequest();
      removeOwnedElectronTabBindings(tabBindingOwner);
    }
    const stayingLive = next === "live" && wasLive;
    const {
      remoteDesktopAcceptance: nextAcceptance,
      remoteDesktopPlacementPending: nextPlacementPending,
    } = resolveStatusPlacement({
      previousAcceptance: coordinator.state.remoteDesktopAcceptance,
      next,
      wasLive,
      continuity,
      remoteDesktopPlacementPending,
    });
    patchState({
      viewports: stayingLive ? coordinator.state.viewports : {},
      lifecycle: next,
      inventoryReady: next === "live" && coordinator.state.inventoryReady,
      remoteDesktopAcceptance: nextAcceptance,
      remoteDesktopPlacementPending: nextPlacementPending,
      supportsNativeBrowserShape: supportsNativeBrowserShape === true,
      supportsSharedAgentInput: supportsSharedAgentInput === true,
      reopenTabHere:
        next === "live" && supportsReopenTabHere ? reopenTabHere : null,
      canMaterializeElectron: canMaterializeElectronTab(
        runtime,
        args.owner.hostId,
        nextAcceptance,
      ),
      errorMessage,
      // The edge INTO live, which is exactly one allocation per established
      // connection: a durable reconnect leaves `live` for `reconnecting` and
      // comes back, and `openSessionsSubscription` re-declares its params
      // against whatever major THAT incarnation serves. Guarded on `wasLive`
      // rather than allocating on every status so a `reconnecting` ->
      // `failed` -> `reconnecting` churn does not invent connections that
      // never opened.
      //
      // ALLOCATED, not incremented off the current value: this coordinator may
      // itself be a replacement for a disposed one whose consumers are still
      // mounted holding its answers, and counting from this instance's own
      // state would hand them back a number that instance already used. See
      // `allocateConnectionGeneration`.
      connectionGeneration:
        next === "live" && !wasLive
          ? allocateConnectionGeneration()
          : coordinator.state.connectionGeneration,
    });
    // Reaching `live` is the progress that re-arms the release sweep for this
    // coordinator: the stream actually opened, so a later failure is a new
    // episode rather than the one already swept.
    //
    // `live` and NOT merely "left `failed`". A retry publishes `connecting`
    // on the way out, and main forwards that as a status like any other, so
    // re-arming on it would hand the flag back once per ATTEMPT - which is
    // once per sweep, leaving the sweep able to feed itself exactly as before.
    // `reconnecting` needs no arm of its own: it is only reachable from
    // `live`, which has already cleared this.
    //
    // Set before the sweep below, which may re-enter this setter synchronously.
    if (next === "live") coordinator.sweptSinceFailure = false;
    // AFTER the patch, so this coordinator is already carrying the message the
    // sweep reads it by and cannot be re-asked as one of its own targets.
    if (next === "failed" && !isBrowserSessionsWindowCapRefusal(errorMessage)) {
      retryCapRefusedCoordinators();
    }
  };

  const onFrame = (frame: BrowserSessionsUxServerFrame): void => {
    if (
      frame.kind === "sessionCreated" &&
      frame.session.tabs.some((tab) => tab.status === "provisioning")
    ) {
      recordProvisioningReceipt(frame.session);
    }
    if (frame.kind === "viewportState") {
      const current = coordinator.state.viewports[frame.tabId];
      if (current !== undefined && current.revision > frame.revision) return;
      const { kind: _kind, hasBinaryPayload: _binary, ...viewport } = frame;
      patchState({
        viewports: { ...coordinator.state.viewports, [frame.tabId]: viewport },
      });
      return;
    }
    handleBrowserSessionsFrame({
      frame,
      scope: args.scope,
      hostId: args.owner.hostId,
      setItems: (items) => {
        const tabIds = new Set(
          items.flatMap((item) => item.tabs.map((tab) => tab.tabId)),
        );
        patchState({
          items,
          viewports: Object.fromEntries(
            Object.entries(coordinator.state.viewports).filter(([tabId]) =>
              tabIds.has(tabId),
            ),
          ),
          inventoryReady:
            frame.kind === "snapshot" || coordinator.state.inventoryReady,
        });
      },
      pendingCloses,
      pendingAttaches,
      pendingCrashRetries,
      pendingMoves,
      pendingViewports,
      pendingOpens,
      pendingOpensOnWindow,
      pendingReopens,
      pendingPreviews,
      onRemoteDesktopAcceptance: (acceptance) => {
        patchState({
          remoteDesktopAcceptance: acceptance,
          remoteDesktopPlacementPending: false,
          canMaterializeElectron: canMaterializeElectronTab(
            runtime,
            args.owner.hostId,
            acceptance,
          ),
        });
      },
      presenters: selectBrowserSessionsPresenters(runtimes),
      currentItems: () => coordinator.state.items,
    });
  };

  const onTabBound = (capability: BrowserViewNativeTabCapability): void => {
    const browserView = runtime.browserView;
    if (browserView === null) return;
    publishElectronTabBinding(tabBindingOwner, browserView, capability);
  };

  const start = (): void => {
    patchState({
      items: [],
      lifecycle: "connecting",
      inventoryReady: false,
      supportsNativeBrowserShape: false,
      supportsSharedAgentInput: false,
      remoteDesktopAcceptance: null,
      remoteDesktopPlacementPending: false,
      reopenTabHere: null,
      canMaterializeElectron: canMaterializeElectronTab(
        runtime,
        args.owner.hostId,
        null,
      ),
      errorMessage: null,
    });
    lifecycle = "connecting";
    heldLiveCycle = false;
    session = openBrowserSessionsSession({
      key: {
        scope: args.scope,
        hostId: args.owner.hostId,
        identityKey: args.owner.identityKey,
      },
      userId: runtime.userId,
      browserView: runtime.browserView,
      isOwnHost: runtime.localHostId === args.owner.hostId,
      openTransport: runtime.openTransport,
      callbacks: {
        onStatus,
        onFrame,
        onTabBound,
        onTabReleased: (capability) => {
          removeOwnedElectronTabBinding(tabBindingOwner, capability);
        },
        onPlaceFreed: retryCapRefusedCoordinators,
      },
    });
  };

  const stop = (): void => {
    session?.close();
    session = null;
    lifecycle = "closed";
    heldLiveCycle = false;
    removeOwnedElectronTabBindings(tabBindingOwner);
    rejectEveryPendingRequest();
  };

  const restart = (): void => {
    if (disposed) return;
    stop();
    start();
  };

  const coordinator: BrowserSessionsCoordinator = {
    owner: args.owner,
    scope: args.scope,
    captureTabPreview,
    askMainAgain: () => session?.askMainAgain(),
    // Starts connecting, so there is no failure episode to have swept yet.
    sweptSinceFailure: false,
    state: {
      hostId: args.owner.hostId,
      lifecycle: "connecting",
      inventoryReady: false,
      supportsNativeBrowserShape: false,
      supportsSharedAgentInput: false,
      remoteDesktopAcceptance: null,
      remoteDesktopPlacementPending: false,
      reopenTabHere: null,
      canMaterializeElectron: canMaterializeElectronTab(
        args.runtime,
        args.owner.hostId,
        null,
      ),
      // Not allocated: no connection has been established yet, and 0 is below
      // every value the allocator hands out.
      connectionGeneration: 0,
      items: [],
      viewports: {},
      setViewport,
      reportViewport,
      errorMessage: null,
      retry: restart,
      openTab,
      openTabOnWindow,
      prepareOpenTab,
      prepareOpenTabOnWindow,
      closeTab,
      attachTab,
      retryCrashedTab,
      moveTab,
    },
    upsertConsumer: (consumerId, nextRuntime) => {
      runtimes.set(consumerId, nextRuntime);
      if (activeConsumerId !== consumerId) return;
      const changed = runtimeChanged(runtime, nextRuntime, args.owner.hostId);
      runtime = nextRuntime;
      publishElectronCapability();
      if (changed) restart();
    },
    release: (consumerId) => {
      runtimes.delete(consumerId);
      if (activeConsumerId !== consumerId) return runtimes.size;
      const next = runtimes.entries().next().value;
      if (next === undefined) {
        activeConsumerId = null;
        return 0;
      }
      const [nextConsumerId, nextRuntime] = next;
      activeConsumerId = nextConsumerId;
      const changed = runtimeChanged(runtime, nextRuntime, args.owner.hostId);
      runtime = nextRuntime;
      publishElectronCapability();
      if (changed) restart();
      return runtimes.size;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      // The stream closes with this coordinator, and the host releases every
      // claim its opens held on that detach: nothing recorded here can be
      // presented any more.
      for (const item of coordinator.state.items) {
        forgetHandoffTokensForSession(args.owner.hostId, item.sessionId);
      }
      stop();
    },
  };
  start();
  return coordinator;
}

function runtimeChanged(
  current: BrowserSessionsCoordinatorRuntime,
  next: BrowserSessionsCoordinatorRuntime,
  hostId: string,
): boolean {
  return (
    current.browserView !== next.browserView ||
    current.userId !== next.userId ||
    // Which stream a session opens turns on whether the host is this computer's
    // own, which a cold start only learns later. Never the other way: a local
    // host that is briefly unpublished keeps its session.
    (current.localHostId !== hostId && next.localHostId === hostId)
  );
}

/** Only a refusal from the host carries an explanation intended for the person. */
export class BrowserActionRefusal extends Error {}

/**
 * `actionAck` answers every void-result request on this stream, so it routes by
 * REQUEST ID across each pending map rather than assuming a close. Request ids
 * are `crypto.randomUUID()`, so at most one map holds any given one; reading
 * only `pendingCloses` would drop an `attachTab` ack on the floor and leave its
 * promise to time out as though the host had never answered.
 */
function handleActionAck(
  frame: Extract<BrowserSessionsUxServerFrame, { readonly kind: "actionAck" }>,
  pendingByRequestId: readonly PendingRequests<void>[],
): void {
  for (const pendingRequests of pendingByRequestId) {
    const pending = pendingRequests.get(frame.requestId);
    if (pending === undefined) continue;
    if (frame.ok) pending.resolve();
    else if (frame.reason !== null)
      pending.reject(new BrowserActionRefusal(frame.reason));
    else pending.reject(new Error("Browser action failed."));
    return;
  }
}

type BrowserSessionsMetadataFrame = Extract<
  BrowserSessionsUxServerFrame,
  {
    readonly kind: "viewportState" | "burstStarted" | "burstEnded";
  }
>;
const browserSessionsMetadataKinds: ReadonlySet<string> = new Set([
  "viewportState",
  "burstStarted",
  "burstEnded",
]);

/** Viewport and burst metadata have separate consumers. */
function isBrowserSessionsMetadataFrame(
  frame: BrowserSessionsUxServerFrame,
): frame is BrowserSessionsMetadataFrame {
  return browserSessionsMetadataKinds.has(frame.kind);
}

/**
 * The one router for the frames a renderer may see. Its parameter is the
 * protocol's UX projection, so a jar frame is not merely unhandled here - it
 * cannot be handed to it (H10).
 */
function handleBrowserSessionsFrame(args: {
  readonly frame: BrowserSessionsUxServerFrame;
  readonly scope: HostResourceScope;
  readonly hostId: string;
  readonly currentItems: () => readonly BrowserSessionInfo[];
  readonly setItems: (items: readonly BrowserSessionInfo[]) => void;
  readonly pendingCloses: PendingRequests<void>;
  readonly pendingAttaches: PendingRequests<void>;
  readonly pendingCrashRetries: PendingRequests<void>;
  readonly pendingMoves: PendingRequests<void>;
  readonly pendingViewports: PendingRequests<void>;
  readonly pendingOpens: PendingRequests<BrowserOpenedTab>;
  readonly pendingOpensOnWindow: PendingRequests<BrowserOpenTabOnWindowOutcome>;
  readonly pendingReopens: PendingRequests<BrowserReopenTabHereOutcome>;
  readonly pendingPreviews: PendingRequests<BrowserTabPreview>;
  readonly onRemoteDesktopAcceptance: (
    acceptance: RemoteDesktopAcceptance,
  ) => void;
  readonly presenters: readonly BrowserSessionsPresenter[];
}): void {
  const frame = args.frame;
  if (isBrowserSessionsMetadataFrame(frame)) return;
  switch (frame.kind) {
    case "snapshot":
    case "sessionCreated":
    case "sessionUpdated":
    case "sessionClosed": {
      if (frame.kind === "sessionClosed") {
        forgetProvisioningReceipt(args.hostId, frame.sessionId);
        forgetHandoffTokensForSession(args.hostId, frame.sessionId);
      }
      const nextItems = browserSessionsReducer(args.currentItems(), frame);
      if (nextItems !== null) args.setItems(nextItems);
      return;
    }
    case "actionAck":
      handleActionAck(frame, [
        args.pendingCloses,
        args.pendingAttaches,
        args.pendingCrashRetries,
        args.pendingMoves,
        args.pendingViewports,
      ]);
      return;
    case "openTabResult":
      handleOpenTabResult(frame, args.pendingOpens, args.hostId);
      return;
    case "openTabOnWindowResult":
      handleOpenTabOnWindowResult(
        frame,
        args.pendingOpensOnWindow,
        args.hostId,
      );
      return;
    case "remoteDesktopLifecycleAcceptance":
      args.onRemoteDesktopAcceptance({
        desktopWindowId: frame.desktopWindowId,
        accepted: frame.accepted,
        refusalReason: frame.refusalReason,
      });
      return;
    case "tabPreviewResult":
      handleTabPreviewResult(frame, args.pendingPreviews);
      return;
    case "caption":
      applyCaptionFrame(frame, args.scope, args.hostId);
      return;
    case "tabOpened":
      surfaceTabOpenedFrame(frame, args.scope, args.hostId, args.presenters);
      return;
    case "reopenTabHereResult":
      handleReopenTabHereResult(frame, args.pendingReopens);
      return;
    default: {
      // Unreachable: the union is the protocol's own UX projection, so the
      // `never` binding turns a new renderer-reachable frame kind into a
      // compile error.
      const unhandled: never = frame;
      void unhandled;
      appLogger.warn("[browser] unhandled browser.sessions frame", {
        frameKind: args.frame.kind,
      });
    }
  }
}

/**
 * Captions ride an agent burst and the PiP store is keyed by epic, so this arm
 * is epic-scoped twice over. An independent stream never receives one - agents
 * are epic-scoped on the host - and the narrow is what makes that readable
 * here rather than assumed.
 */
function applyCaptionFrame(
  frame: Extract<BrowserSessionsUxServerFrame, { readonly kind: "caption" }>,
  scope: HostResourceScope,
  hostId: string,
): void {
  if (scope.kind !== "epic") return;
  applyPipCaption({
    epicId: scope.epicId,
    hostId,
    sessionId: frame.sessionId,
    tabId: frame.tabId,
    cellTitle: frame.cellTitle,
  });
}

/**
 * Where a host-opened tab is surfaced, which is a different place per scope.
 *
 * An epic stream's surface is that Epic's canvas, reached through a registered
 * presenter. An independent stream has no canvas - its tabs belong to the
 * device's Start Page - and the frame carries no scope restriction of its own,
 * so the arm below routes it rather than dropping it. What it can do there is
 * narrower: the panel is not necessarily mounted, and its tab list is built
 * from the device's inventory, so the identity is recorded for the panel's
 * reconciler to consume when it adopts the row.
 *
 * `source` is the whole decision on that side. A page opening a tab is a
 * gesture the reader made and expects to land on; an agent's is not - and an
 * agent has no business on an independent stream anyway, since agents are
 * epic-scoped on the host, which is exactly why the arm asserts it instead of
 * surfacing whatever arrives.
 */
function surfaceTabOpenedFrame(
  frame: Extract<BrowserSessionsUxServerFrame, { readonly kind: "tabOpened" }>,
  scope: HostResourceScope,
  hostId: string,
  presenters: readonly BrowserSessionsPresenter[],
): void {
  if (scope.kind !== "epic") {
    if (frame.source !== "page") return;
    recordIndependentPageOpenedTab({
      hostId,
      sessionId: frame.sessionId,
      tabId: frame.tabId,
      openerTabId: frame.openerTabId,
      // Read as the frame lands, not when the reconciler gets to it: the
      // gesture was a moment ago, and the reader may have moved on by the
      // next inventory pass.
      raisedWhileFocused: document.hasFocus(),
    });
    return;
  }
  for (const presenter of presenters) {
    if (
      surfaceHostOpenedTab({
        epicId: scope.epicId,
        viewTabId: presenter.viewTabId,
        hostId,
        sessionId: frame.sessionId,
        tabId: frame.tabId,
        source: frame.source,
        navigateNested: presenter.navigateNested,
      })
    ) {
      return;
    }
  }
}

function handleTabPreviewResult(
  frame: Extract<
    BrowserSessionsUxServerFrame,
    { readonly kind: "tabPreviewResult" }
  >,
  pendingPreviews: PendingRequests<BrowserTabPreview>,
): void {
  const pending = pendingPreviews.get(frame.requestId);
  if (pending === undefined) return;
  pending.resolve({
    ok: frame.ok,
    screenshotBase64: frame.screenshotBase64,
    url: frame.url,
    title: frame.title,
    reason: frame.reason,
  });
}

function handleOpenTabResult(
  frame: Extract<
    BrowserSessionsUxServerFrame,
    { readonly kind: "openTabResult" }
  >,
  pendingOpens: PendingRequests<BrowserOpenedTab>,
  hostId: string,
): void {
  const pending = pendingOpens.get(frame.requestId);
  if (pending === undefined) return;
  if (!frame.result.ok) {
    pending.reject(new Error(frame.result.reason));
    return;
  }
  const { sessionId, tabId, handoffToken } = frame.result;
  // Recorded BEFORE the caller learns the tab exists, so the screencast it
  // mounts in response finds the token already there.
  if (handoffToken !== null) {
    recordHandoffToken({ hostId, sessionId, tabId }, handoffToken);
  }
  pending.resolve({ sessionId, tabId, handoffToken });
}

function handleOpenTabOnWindowResult(
  frame: Extract<
    BrowserSessionsUxServerFrame,
    { readonly kind: "openTabOnWindowResult" }
  >,
  pendingOpensOnWindow: PendingRequests<BrowserOpenTabOnWindowOutcome>,
  hostId: string,
): void {
  const pending = pendingOpensOnWindow.get(frame.requestId);
  if (pending === undefined) return;
  if (frame.result.ok && frame.result.handoffToken !== null) {
    recordHandoffToken(
      {
        hostId,
        sessionId: frame.result.sessionId,
        tabId: frame.result.tabId,
      },
      frame.result.handoffToken,
    );
  }
  pending.resolve(frame.result);
}

function handleReopenTabHereResult(
  frame: Extract<
    BrowserSessionsUxServerFrame,
    { readonly kind: "reopenTabHereResult" }
  >,
  pendingReopens: PendingRequests<BrowserReopenTabHereOutcome>,
): void {
  const pending = pendingReopens.get(frame.requestId);
  if (pending === undefined) return;
  pending.resolve(frame.result);
}

function rejectPendingRequests<
  T extends { readonly reject: (error: Error) => void },
>(pendingRequests: Map<string, T>, error: Error): void {
  pendingRequests.forEach((pending) => pending.reject(error));
  pendingRequests.clear();
}
