import { randomUUID } from "node:crypto";
import {
  BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  BROWSER_DIALOG_URL_MAX_CHARS,
  NATIVE_CAPTURE_MAX_FRAME_BYTES,
  NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
  NATIVE_POINTER_VIEW_CHANGED_MESSAGE,
  type BrowserCdpResult,
  type BrowserResizedEmbeds,
  type BrowserSessionsClientFrame,
  type BrowserSessionsServerFrame,
  type BrowserStorageState,
  type BrowserViewportGeometry,
  type ElectronTabGuestClosedReason,
} from "@traycer/protocol/host/browser/contracts";
import {
  browserViewNativeTabKeyId,
  type BrowserViewNativeTabCapability,
  type BrowserViewNativeTabKey,
  type BrowserViewElectronViewport,
} from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserViewElectronTabCdpDispatch,
  BrowserViewEnsureTab,
  BrowserViewHomePartitionGate,
  BrowserViewNativeTabReading,
  BrowserViewNativeTabTransfer,
  BrowserViewOrphanTabRelease,
  BrowserViewPrimaryJarGate,
  BrowserViewSeed,
  BrowserViewTypedAddressLogins,
} from "../browser-view/browser-view-port";
import { describeLogError, log } from "../app/logger";
import { goesToPageBeingLeft } from "../browser-view/debug/viewer-wheel";
import { remainingInputTime } from "../browser-view/manager/browser-input-turn";
import type { NativeCaptureSource } from "../browser-view/capture/native-capture-source";
import type {
  BrowserViewNativeDialogEvent,
  BrowserViewNativeTakeover,
} from "../browser-view/manager/browser-view-native-capture";
import {
  NativeCaptureCoordinator,
  type NativeCaptureBinding,
  type NativeCaptureStart,
  type NativeCaptureStream,
  type NativeCaptureStreamHandlers,
} from "./native-capture/native-capture-coordinator";

/**
 * How long a typed address waits for the home's answer. The home may itself
 * wait for this desktop's jar, 4 s at most, on the first page of a connection.
 */
const TYPED_ADDRESS_LOGINS_TIMEOUT_MS = 5_000;

type CreateElectronTabFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "createElectronTab" }
>;
type ElectronTabAcceptedFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "electronTabAccepted" }
>;
type ElectronTabSeedResultFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "electronTabSeedResult" }
>;
type ReleaseElectronTabFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "releaseElectronTab" }
>;
type ReleaseStaleElectronGuestFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "releaseStaleElectronGuest" }
>;
type NativePictureCheck = Extract<
  BrowserSessionsServerFrame,
  { kind: "checkNativePicture" }
>;
type CdpRequestFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "cdpRequest" }
>;
type ElectronViewportRequest = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "electronViewportRequest" }
>;
type StartNativeCaptureFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "startNativeCapture" }
>;

/**
 * The native surface this lifecycle drives, which is the `BrowserViewManager`
 * in production. Declared structurally so the suites drive the real frame flow
 * against a recording double instead of an Electron app.
 */
export interface BrowserSessionsTabPort {
  ensureTab(
    windowId: string,
    input: BrowserViewEnsureTab,
  ): Promise<BrowserViewNativeTabCapability>;
  /**
   * `replaced` when the guest was on a jar the saved-logins pref no longer
   * names, and was closed rather than started: its home is told so, and
   * places it again.
   */
  acceptTab(
    input: BrowserViewNativeTabCapability,
  ): Promise<"activated" | "replaced">;
  releaseTab(input: BrowserViewNativeTabCapability): Promise<boolean>;
  releaseOrphanTab(
    windowId: string,
    input: BrowserViewOrphanTabRelease,
  ): Promise<string | null>;
  checkNativePicture?(
    input: BrowserViewNativeTabCapability,
    proof: NativePictureCheck["proof"],
    signal: AbortSignal,
  ): Promise<(() => boolean) | null>;
  dispatchElectronTabCdp(
    input: BrowserViewElectronTabCdpDispatch,
  ): Promise<BrowserCdpResult>;
  applyElectronTabViewport(
    input: BrowserViewElectronViewport & {
      readonly reportResize?: (notice: BrowserResizedEmbeds) => void;
    },
  ): Promise<BrowserViewportGeometry>;
  isElectronTabTouchConfirmed?(input: BrowserViewNativeTabCapability): boolean;
  onNativeTabStatusChange(
    listener: (reading: BrowserViewNativeTabReading) => void,
  ): () => void;
  onNativeTabTransferred(
    listener: (transfer: BrowserViewNativeTabTransfer) => void,
  ): () => void;
  onTypedAddress(source: BrowserViewTypedAddressLogins): () => void;
}

/**
 * The native guests' capture surface, which is the `BrowserViewManager` in
 * production: pixels, relayed dialogs and the person's takeover gestures.
 */
export interface BrowserSessionsNativeCapturePort {
  createNativeCaptureSource(
    input: BrowserViewNativeTabCapability,
  ): NativeCaptureSource | null;
  onNativeTabDialog(
    listener: (event: BrowserViewNativeDialogEvent) => void,
  ): () => void;
  onNativeTabTakeover(
    listener: (takeover: BrowserViewNativeTakeover) => void,
  ): () => void;
  setNativeTabDialogOwner(
    input: BrowserViewNativeTabCapability,
    dialogId: string,
    owner: "desktop" | "remote",
  ): void;
  answerNativeTabDialog(
    input: BrowserViewNativeTabCapability,
    dialogId: string,
    accept: boolean,
    promptText: string | null,
  ): boolean;
  resetNativeTabInput(input: BrowserViewNativeTabCapability): void;
}

export interface ElectronTabsNativeCapture {
  readonly port: BrowserSessionsNativeCapturePort;
  /**
   * Whether this connection may capture: a `@2.3` host on this machine's own
   * link. Read at call time, since the version settles after the attach.
   */
  readonly available: () => boolean;
  readonly openStream: (
    start: NativeCaptureStart,
    handlers: NativeCaptureStreamHandlers,
  ) => NativeCaptureStream | null;
}

export interface ElectronTabsOptions {
  readonly hostId: string;
  /** The window this stream belongs to; every native tab is born into it. */
  readonly windowId: string;
  /**
   * True when this stream connects to a remote computer rather than this
   * machine's own host. Main decides partition placement from this rather
   * than trusting a host-sent field.
   */
  readonly remoteRoute: boolean;
  /**
   * Whether `createElectronTab` may be admitted on this connection: always true
   * for a local route; true on a remote route only after the host has accepted
   * `remoteDesktopLifecycleReady` for this window.
   */
  readonly canAcceptCreate: () => boolean;
  readonly tabs: BrowserSessionsTabPort;
  /**
   * The live stream incarnation, read at call time rather than captured: a
   * birth outlives no connection, but the value is minted and dropped by the
   * stream around this layer. The seed's jar write is priced against it,
   * exactly as an observed frame is.
   */
  readonly connectionId: () => string | null;
  /** Read as each command arrives: another host can answer the next stream. */
  readonly supportsNativePictures?: () => boolean;
  readonly sendsFingerPairs: () => boolean;
  /** Whether the home answers `electronTabSeedRequest` on the live connection. */
  readonly answersTypedAddresses: () => boolean;
  /**
   * The forget-ledger revision the live connection has acked, 0 off it. Read
   * as a create arrives and carried on its seed: see `BrowserViewSeed`.
   */
  readonly forgetLedgerAcked: () => number;
  /** Read as a create arrives and carried on its seed: see `BrowserViewSeed`. */
  readonly primaryJarGate: () => BrowserViewPrimaryJarGate;
  /** Read as a create arrives and carried on its seed: see `BrowserViewSeed`. */
  readonly homePartitionGate: () => BrowserViewHomePartitionGate | null;
  readonly sendFrame: (frame: BrowserSessionsClientFrame) => void;
  /**
   * The renderer's half of a native tab: identity only, never the seed. It is
   * what lets the renderer bind a surface to a tab main created.
   */
  readonly onTabBound: (capability: BrowserViewNativeTabCapability) => void;
  readonly onTabReleased: (capability: BrowserViewNativeTabCapability) => void;
  /**
   * A host-requested release of an accepted `primary` tab closed its guest:
   * send the write-back its partition still owes. Awaited while the tab still
   * counts as held ({@link ElectronTabs.hasLivePrimaryTab}), so that write-back
   * is admitted and routed as the tab's own. Never rejects.
   */
  readonly flushPrimaryRelease: () => Promise<void>;
  /**
   * A `releaseElectronTab` from the host has settled, its write-back flush
   * included, whether or not it found a guest to close.
   */
  readonly onReleaseSettled: (
    frame: Extract<
      BrowserSessionsServerFrame,
      { readonly kind: "releaseElectronTab" }
    >,
  ) => void;
  readonly onDemandChanged: () => void;
  /** `null` where this desktop offers no capture. */
  readonly nativeCapture: ElectronTabsNativeCapture | null;
}

interface ElectronTabBirth {
  readonly create: CreateElectronTabFrame;
  /** The connection generation the create arrived on. */
  readonly connectionGeneration: number;
  readonly settled: Promise<void>;
  provisioned: BrowserViewNativeTabCapability | null;
  accepted: ElectronTabAcceptedFrame | null;
  cancelled: boolean;
  activated: boolean;
  published: boolean;
  lastStatus: BrowserViewNativeTabReading | null;
  /** Sent `nativeCaptureBindingCapability` for its provisioning. */
  captureDeclared: boolean;
}

export interface ElectronTabs {
  handleFrame(frame: BrowserSessionsServerFrame): void;
  /**
   * Is the guest behind `tabId` on screen right now? `null` when this stream
   * owns no native guest for it, which is the ordinary answer for a tab that
   * lives on the host's own side.
   *
   * The reading is the manager's `viewed`, the same fact `electronTabState`
   * reports: a tile bound to this guest and visible.
   */
  isTabViewed(tabId: string): boolean | null;
  /** Every guest this stream has provisioned and not retired. */
  liveTabs(): readonly BrowserViewNativeTabCapability[];
  /** Whether this stream owns a host-accepted primary tab (or is finishing its close). */
  hasLivePrimaryTab(): boolean;
  /** Whether a host-requested release of a `primary` tab is still settling here. */
  isReleasingPrimaryTab(): boolean;
  /** Marks a closed primary tab registration retired after last-tab cookie flush completes. */
  retireClosedPrimaryRegistration(
    capability: BrowserViewNativeTabCapability,
  ): void;
  /**
   * This desktop destroyed `capability`'s guest itself, for `reason`: a jar
   * it switched or wiped, now in place (`replaced`), or a task no longer
   * editable in that window (`closedHere`). An accepted birth is retired and
   * the home told with `electronTabGuestClosed`; a birth still waiting on its
   * `electronTabAccepted` is told in answer to that accept. Anything else is
   * not this stream's to report.
   */
  reportGuestClosed(
    capability: BrowserViewNativeTabCapability,
    reason: ElectronTabGuestClosedReason,
  ): void;
  hasDemand(): boolean;
  replayBindings(): void;
  /**
   * The account this stream was opened for has left - another signed in, or
   * the person signed out. Every guest it holds closes, accepted or not, the
   * way a window close takes them: one account's work must never go on as
   * the next's. Its home, losing the stream, suspends the tabs to dormant,
   * and places them again when that account is back.
   */
  closeEveryGuest(): void;
  connect(): void;
  disconnect(): void;
  dispose(): void;
}

/**
 * A birth's position in the create -> provision -> accept lifecycle. `accepted`
 * outranks `retired` deliberately: cancelling a birth the host already accepted
 * must not make it look releasable.
 */
type ElectronTabBirthStatus =
  | "pending"
  | "provisioned"
  | "accepted"
  | "retired";

function birthStatus(birth: ElectronTabBirth): ElectronTabBirthStatus {
  const provisioned = birth.provisioned;
  if (
    provisioned !== null &&
    birth.accepted?.registrationId === provisioned.registrationId
  ) {
    return "accepted";
  }
  if (birth.cancelled) return "retired";
  return provisioned === null ? "pending" : "provisioned";
}

/** The provisioning the host accepted, or `null` while it has not. */
function acceptedProvisioning(
  birth: ElectronTabBirth,
): BrowserViewNativeTabCapability | null {
  return birthStatus(birth) === "accepted" ? birth.provisioned : null;
}

/**
 * Owns Electron births for one durable `browser.sessions` lifecycle, in the
 * MAIN process.
 *
 * This is the renderer's `electron-tabs.ts` with the IPC taken out of the
 * middle: `createElectronTab` - the frame that carries `seedStorageState` - is
 * consumed here and handed straight to the native manager, so the seed never
 * exists in a renderer heap and no IPC channel can be asked for one. The
 * renderer keeps the surface directory, fed by `tabBound` / `tabReleased`,
 * which carry identity and nothing else.
 */
export function createElectronTabs(options: ElectronTabsOptions): ElectronTabs {
  let disposed = false;
  let connected = true;
  let connectionGeneration = 0;
  const birthByRequestId = new Map<string, ElectronTabBirth>();
  const requestIdByTabKey = new Map<string, string>();
  const releaseByIncarnation = new Map<string, Promise<void>>();
  /**
   * Releases still closing a guest. Each counts as demand, so the stream
   * stays up for a create the host sends behind a release, however many
   * tasks later it arrives.
   */
  let releasesInFlight = 0;
  let primaryReleasesInFlight = 0;
  const closedPrimaryRegistrationIds = new Set<string>();
  /**
   * Registrations provisioned here whose guest this desktop destroyed before
   * the host's `electronTabAccepted` landed, with the reason it did. The host
   * commits the binding before it sends that accept, so the accept is
   * answered with `electronTabGuestClosed` rather than activated.
   */
  const guestsClosedBeforeAccept = new Map<
    string,
    ElectronTabGuestClosedReason
  >();
  const holdingDemand = <T>(release: Promise<T>): Promise<T> => {
    releasesInFlight += 1;
    return release.finally(() => {
      releasesInFlight -= 1;
      options.onDemandChanged();
    });
  };
  let disposeStatusSubscription: (() => void) | null = null;
  let disposeTransferSubscription: (() => void) | null = null;
  let disposeCaptureSubscriptions: (() => void) | null = null;
  let disposeTypedAddressSource: (() => void) | null = null;
  /** The typed addresses whose load waits for the home, by request id. */
  const waitingAddresses = new Map<
    string,
    (answer: ElectronTabSeedResultFrame | null) => void
  >();
  const nativeCapture = options.nativeCapture;

  const captureKeyFor = (
    binding: NativeCaptureBinding,
  ): BrowserViewNativeTabCapability => ({
    hostId: options.hostId,
    sessionId: binding.sessionId,
    tabId: binding.tabId,
    registrationId: binding.registrationId,
  });

  /** The live, accepted birth holding exactly this binding. */
  const capturableBirth = (
    binding: NativeCaptureBinding,
  ): ElectronTabBirth | null => {
    const birth = findProvisionedBirthByTabId(
      birthByRequestId.values(),
      binding.tabId,
    );
    if (
      birth === null ||
      birth.create.sessionId !== binding.sessionId ||
      acceptedProvisioning(birth)?.registrationId !== binding.registrationId
    ) {
      return null;
    }
    return birth;
  };

  const coordinator =
    nativeCapture === null
      ? null
      : new NativeCaptureCoordinator({
          canCapture: (binding) =>
            !disposed &&
            connected &&
            nativeCapture.available() &&
            capturableBirth(binding)?.captureDeclared === true,
          createSource: (binding) =>
            nativeCapture.port.createNativeCaptureSource(
              captureKeyFor(binding),
            ),
          openStream: (start, handlers) =>
            nativeCapture.openStream(start, handlers),
          reportStopped: (stop, reason) => {
            if (disposed || !connected) return;
            options.sendFrame({
              kind: "nativeCaptureStopped",
              hasBinaryPayload: false,
              sessionId: stop.sessionId,
              tabId: stop.tabId,
              registrationId: stop.registrationId,
              captureGeneration: stop.captureGeneration,
              reason,
            });
          },
          maxFrameBytes: NATIVE_CAPTURE_MAX_FRAME_BYTES,
          now: Date.now,
        });

  const ensureCaptureSubscriptions = (): void => {
    if (nativeCapture === null || disposeCaptureSubscriptions !== null) return;
    const offDialog = nativeCapture.port.onNativeTabDialog((event) => {
      if (event.key.hostId !== options.hostId) return;
      if (disposed || !connected || capturableBirth(event.key) === null) return;
      const binding = {
        sessionId: event.key.sessionId,
        tabId: event.key.tabId,
        registrationId: event.key.registrationId,
      };
      if (event.kind === "opened") {
        options.sendFrame({
          kind: "electronDialogOpened",
          hasBinaryPayload: false,
          ...binding,
          dialogId: event.dialog.dialogId,
          type: event.dialog.type,
          message: event.dialog.message.slice(
            0,
            BROWSER_DIALOG_MESSAGE_MAX_CHARS,
          ),
          defaultPrompt: event.dialog.defaultPrompt.slice(
            0,
            BROWSER_DIALOG_MESSAGE_MAX_CHARS,
          ),
          url: event.dialog.url.slice(0, BROWSER_DIALOG_URL_MAX_CHARS),
        });
        return;
      }
      options.sendFrame({
        kind: "electronDialogClosed",
        hasBinaryPayload: false,
        ...binding,
        dialogId: event.dialogId,
        accepted: event.accepted,
        answeredBy: event.answeredBy,
      });
    });
    const offTakeover = nativeCapture.port.onNativeTabTakeover((takeover) => {
      if (takeover.key.hostId !== options.hostId) return;
      if (disposed || !connected || coordinator === null) return;
      // Only a binding a remote device is watching has anything to take back.
      if (!coordinator.isCapturing(takeover.key)) return;
      options.sendFrame({
        kind: "electronTabTakeover",
        hasBinaryPayload: false,
        sessionId: takeover.key.sessionId,
        tabId: takeover.key.tabId,
        registrationId: takeover.key.registrationId,
        trigger: takeover.trigger,
      });
    });
    disposeCaptureSubscriptions = () => {
      offDialog();
      offTakeover();
    };
  };

  const retireCapture = (birth: ElectronTabBirth): void => {
    if (coordinator === null || birth.provisioned === null) return;
    coordinator.retireBinding({
      sessionId: birth.create.sessionId,
      tabId: birth.create.tabId,
      registrationId: birth.provisioned.registrationId,
    });
  };

  const handleStartCapture = (frame: StartNativeCaptureFrame): void => {
    if (coordinator === null) return;
    coordinator.handleStart({
      sessionId: frame.sessionId,
      tabId: frame.tabId,
      registrationId: frame.registrationId,
      captureGeneration: frame.captureGeneration,
      captureToken: frame.captureToken,
      params: {
        quality: frame.quality,
        maxFramesPerSecond: frame.maxFramesPerSecond,
        maxWidth: frame.maxWidth,
        maxHeight: frame.maxHeight,
      },
    });
  };

  const isCurrentConnection = (generation: number): boolean =>
    !disposed && connected && generation === connectionGeneration;

  const sendCurrentTabState = (
    birth: ElectronTabBirth,
    change: BrowserViewNativeTabReading,
  ): void => {
    if (!disposed && connected) sendTabState(options, birth, change);
  };

  const nativeKeyFor = (
    birth: ElectronTabBirth,
    registrationId: string,
  ): BrowserViewNativeTabCapability => ({
    hostId: options.hostId,
    sessionId: birth.create.sessionId,
    tabId: birth.create.tabId,
    registrationId,
  });

  async function releaseBirth(birth: ElectronTabBirth): Promise<void> {
    if (birth.provisioned === null) return;
    const registrationId = birth.provisioned.registrationId;
    const capability = nativeKeyFor(birth, registrationId);
    const tabKey = browserViewNativeTabKeyId(capability);
    const incarnationKey = `${tabKey}:${registrationId}`;
    const existing = releaseByIncarnation.get(incarnationKey);
    if (existing !== undefined) return existing;
    retireCapture(birth);
    const pending = holdingDemand(
      options.tabs
        .releaseTab(capability)
        .then(() => {
          options.onTabReleased(capability);
          if (birthByRequestId.get(birth.create.requestId) === birth) {
            birthByRequestId.delete(birth.create.requestId);
          }
          if (requestIdByTabKey.get(tabKey) === birth.create.requestId) {
            requestIdByTabKey.delete(tabKey);
          }
          releaseByIncarnation.delete(incarnationKey);
        })
        .catch((cause: unknown) => {
          releaseByIncarnation.delete(incarnationKey);
          throw cause;
        }),
    );
    releaseByIncarnation.set(incarnationKey, pending);
    return pending;
  }

  /**
   * Drops a birth's bookkeeping. `notifyReleased` is explicit because
   * `rollbackUnacceptedBirth` follows this with `releaseBirth`, which emits
   * `onTabReleased` itself once the tab is actually released - so notifying
   * here too sent the same `registrationId` twice on every disconnect,
   * dispose and stale-provision rollback.
   */
  const retireBirth = (
    birth: ElectronTabBirth,
    notifyReleased: boolean,
  ): void => {
    retireCapture(birth);
    birth.cancelled = true;
    const tabKey = browserViewNativeTabKeyId({
      hostId: options.hostId,
      sessionId: birth.create.sessionId,
      tabId: birth.create.tabId,
    });
    if (birthByRequestId.get(birth.create.requestId) === birth) {
      birthByRequestId.delete(birth.create.requestId);
    }
    if (requestIdByTabKey.get(tabKey) === birth.create.requestId) {
      requestIdByTabKey.delete(tabKey);
    }
    if (birth.provisioned !== null) {
      closedPrimaryRegistrationIds.delete(birth.provisioned.registrationId);
      guestsClosedBeforeAccept.delete(birth.provisioned.registrationId);
    }
    if (notifyReleased && birth.provisioned !== null) {
      options.onTabReleased(
        nativeKeyFor(birth, birth.provisioned.registrationId),
      );
    }
    options.onDemandChanged();
  };

  function rollbackUnacceptedBirth(birth: ElectronTabBirth): void {
    if (birthStatus(birth) === "accepted") return;
    // `releaseBirth` owns the notification here: it fires after the tab is
    // genuinely gone, which is what a consumer of `tabReleased` wants.
    retireBirth(birth, false);
    void releaseBirth(birth).catch(() => undefined);
  }

  const ensureStatusSubscription = (): void => {
    if (disposeStatusSubscription !== null) return;
    disposeStatusSubscription = options.tabs.onNativeTabStatusChange(
      (change) => {
        const birth = findProvisionedBirth(
          birthByRequestId.values(),
          options.hostId,
          change.sessionId,
          change.tabId,
        );
        if (
          birth === null ||
          birth.provisioned?.registrationId !== change.registrationId
        ) {
          return;
        }
        // Kept for a later replay, which is not the commit's own report.
        birth.lastStatus = { ...change, userActivated: false };
        sendCurrentTabState(birth, change);
      },
    );
  };

  /**
   * The guest behind one of this window's births just moved to another window.
   *
   * Nothing else retires an ACCEPTED birth: the move sends no
   * `releaseElectronTab`, and `rollbackUnacceptedBirth` returns early for one.
   * Left standing it would refuse the move back (`canReplaceElectronTabBirth`
   * answers `identity_violation`) and keep answering `isTabViewed` and CDP
   * frames for a tab this window no longer owns.
   *
   * Matched on the registration id the transfer RETIRED, which is the only
   * thing that names the losing window: the destination window's own birth for
   * this tab is still `provisioned === null` inside its `ensureTab`, so it
   * cannot match, and a window that held the tab in some earlier incarnation
   * carries a different id. `notifyReleased` is true because this is the one
   * retirement with no `releaseBirth` behind it to emit for it - and that
   * notification, carrying the OLD id, is what the renderer's binding
   * directory needs to drop its entry.
   */
  const retireTransferredBirths = (
    transfer: BrowserViewNativeTabTransfer,
  ): void => {
    if (transfer.key.hostId !== options.hostId) return;
    for (const birth of Array.from(birthByRequestId.values())) {
      if (birth.cancelled) continue;
      if (birth.create.sessionId !== transfer.key.sessionId) continue;
      if (birth.create.tabId !== transfer.key.tabId) continue;
      const registrationId = birth.provisioned?.registrationId ?? null;
      if (registrationId !== transfer.previousRegistrationId) continue;
      retireBirth(birth, true);
    }
  };

  const ensureTransferSubscription = (): void => {
    if (disposeTransferSubscription !== null) return;
    disposeTransferSubscription = options.tabs.onNativeTabTransferred(
      (transfer) => {
        retireTransferredBirths(transfer);
      },
    );
  };

  /** The gates are read as the home's frame arrives: see `BrowserViewSeed`. */
  const gatedSeed = (state: BrowserStorageState): BrowserViewSeed => ({
    ...state,
    forgetLedgerAcked: options.forgetLedgerAcked(),
    primaryJar: options.primaryJarGate(),
    homePartition: options.homePartitionGate(),
  });

  /**
   * The saved logins of an address the person typed in one of this stream's
   * tabs. A tab on this machine's own host needs none: it lives in the jar
   * the logins are in.
   */
  const typedAddressLogins: BrowserViewTypedAddressLogins = (tab, url) => {
    if (
      disposed ||
      !connected ||
      !options.remoteRoute ||
      tab.hostId !== options.hostId ||
      !options.answersTypedAddresses()
    ) {
      return null;
    }
    const birth = findProvisionedBirth(
      birthByRequestId.values(),
      options.hostId,
      tab.sessionId,
      tab.tabId,
    );
    if (
      birth === null ||
      birth.create.profile !== "primary" ||
      acceptedProvisioning(birth)?.registrationId !== tab.registrationId
    ) {
      return null;
    }
    const requestId = randomUUID();
    const { promise, resolve } =
      Promise.withResolvers<BrowserViewEnsureTab | null>();
    const timer = setTimeout(() => {
      waitingAddresses.get(requestId)?.(null);
    }, TYPED_ADDRESS_LOGINS_TIMEOUT_MS);
    waitingAddresses.set(requestId, (answer) => {
      waitingAddresses.delete(requestId);
      clearTimeout(timer);
      const state = answer?.seedStorageState ?? null;
      resolve(
        state === null || state.cookies.length === 0
          ? null
          : {
              hostId: options.hostId,
              sessionId: tab.sessionId,
              tabId: tab.tabId,
              requestedUrl: url,
              profile: "primary",
              remoteRoute: options.remoteRoute,
              // The page's script half is a birth's alone.
              seedStorageState: gatedSeed({
                cookies: state.cookies,
                origins: [],
              }),
              connectionId: options.connectionId(),
            },
      );
    });
    options.sendFrame({
      kind: "electronTabSeedRequest",
      hasBinaryPayload: false,
      requestId,
      sessionId: tab.sessionId,
      tabId: tab.tabId,
      registrationId: tab.registrationId,
      url,
    });
    return promise;
  };

  /** Lets every waiting address load without its logins. */
  const releaseWaitingAddresses = (): void => {
    for (const settle of Array.from(waitingAddresses.values())) settle(null);
  };

  const activateAcceptedBirth = (birth: ElectronTabBirth): void => {
    const provisioned = acceptedProvisioning(birth);
    if (birth.activated || provisioned === null) return;
    birth.activated = true;
    const generation = connectionGeneration;
    void options.tabs
      .acceptTab(nativeKeyFor(birth, provisioned.registrationId))
      .then((outcome) => {
        if (outcome !== "replaced" || !isCurrentConnection(generation)) return;
        if (birthByRequestId.get(birth.create.requestId) !== birth) return;
        reportClosedGuest(birth, "replaced");
      })
      .catch((cause: unknown) => {
        log.warn("[browser-sessions] electron tab activation failed", {
          error: describeLogError(cause),
          sessionId: birth.create.sessionId,
          tabId: birth.create.tabId,
        });
      });
  };

  const publishAcceptedBirth = (birth: ElectronTabBirth): void => {
    const provisioned = acceptedProvisioning(birth);
    if (birth.published || provisioned === null) return;
    birth.published = true;
    options.onTabBound(nativeKeyFor(birth, provisioned.registrationId));
  };

  const acceptCreate = (frame: CreateElectronTabFrame): Promise<void> => {
    const generation = connectionGeneration;
    const existing = birthByRequestId.get(frame.requestId);
    if (existing !== undefined) {
      if (!sameCreate(existing.create, frame)) {
        sendCreateFailure(
          options,
          frame,
          "identity_violation",
          identityMessage(frame),
        );
        return Promise.resolve();
      }
      return existing.settled;
    }
    if (!options.canAcceptCreate()) {
      sendCreateFailure(
        options,
        frame,
        "native_unavailable",
        "Native tab placement is not accepted on this connection.",
      );
      return Promise.resolve();
    }

    const tabKey = browserViewNativeTabKeyId({
      hostId: options.hostId,
      sessionId: frame.sessionId,
      tabId: frame.tabId,
    });
    const existingRequestId = requestIdByTabKey.get(tabKey);
    if (
      existingRequestId !== undefined &&
      existingRequestId !== frame.requestId
    ) {
      const previous = birthByRequestId.get(existingRequestId);
      if (!canReplaceElectronTabBirth(frame, previous)) {
        sendCreateFailure(
          options,
          frame,
          "identity_violation",
          identityMessage(frame),
        );
        return Promise.resolve();
      }
      if (previous !== undefined) retireBirth(previous, true);
    }
    ensureStatusSubscription();
    ensureTransferSubscription();
    disposeTypedAddressSource ??=
      options.tabs.onTypedAddress(typedAddressLogins);

    const birth: ElectronTabBirth = {
      create: frame,
      settled: options.tabs
        .ensureTab(options.windowId, {
          hostId: options.hostId,
          sessionId: frame.sessionId,
          tabId: frame.tabId,
          requestedUrl: frame.requestedUrl,
          profile: frame.profile,
          remoteRoute: options.remoteRoute,
          seedStorageState:
            frame.profile === "isolated" || frame.seedStorageState === null
              ? null
              : gatedSeed(frame.seedStorageState),
          connectionId: options.connectionId(),
        })
        .then((provisioned) => {
          if (
            !sameNativeKey(
              provisioned,
              options.hostId,
              frame.sessionId,
              frame.tabId,
            )
          ) {
            sendCreateFailure(
              options,
              frame,
              "identity_violation",
              identityMessage(frame),
            );
            void options.tabs.releaseTab(provisioned).catch(() => undefined);
            retireBirth(birth, true);
            return;
          }
          birth.provisioned = provisioned;
          if (birth.cancelled || !isCurrentConnection(generation)) {
            rollbackUnacceptedBirth(birth);
            return;
          }
          options.sendFrame({
            kind: "electronTabProvisioned",
            hasBinaryPayload: false,
            requestId: frame.requestId,
            sessionId: frame.sessionId,
            tabId: frame.tabId,
            registrationId: provisioned.registrationId,
          });
          if (nativeCapture?.available() === true) {
            birth.captureDeclared = true;
            ensureCaptureSubscriptions();
            options.sendFrame({
              kind: "nativeCaptureBindingCapability",
              hasBinaryPayload: false,
              sessionId: frame.sessionId,
              tabId: frame.tabId,
              registrationId: provisioned.registrationId,
              nativeCapture: NATIVE_CAPTURE_CAPABILITY,
            });
          }
          activateAcceptedBirth(birth);
          publishAcceptedBirth(birth);
        })
        .catch((cause: unknown) => {
          if (birth.cancelled || !isCurrentConnection(generation)) return;
          options.sendFrame(
            createFailureFrame(
              frame,
              "native_create_failed",
              cause instanceof Error ? cause.message : String(cause),
            ),
          );
          retireBirth(birth, true);
        }),
      connectionGeneration: generation,
      provisioned: null,
      accepted: null,
      cancelled: false,
      activated: false,
      published: false,
      lastStatus: null,
      captureDeclared: false,
    };
    birthByRequestId.set(frame.requestId, birth);
    requestIdByTabKey.set(tabKey, frame.requestId);
    options.onDemandChanged();
    return birth.settled;
  };

  /**
   * The host's release of one registration. A birth already provisioned is
   * retired and its close started before this returns, as is a guest with no
   * birth: a create for the key right behind the release then waits for the
   * close and births fresh, rather than restoring the guest being released.
   */
  const release = (frame: ReleaseElectronTabFrame): Promise<void> => {
    const tabKey = browserViewNativeTabKeyId({
      hostId: options.hostId,
      sessionId: frame.sessionId,
      tabId: frame.tabId,
    });
    const createRequestId = requestIdByTabKey.get(tabKey);
    const birth =
      createRequestId === undefined
        ? undefined
        : birthByRequestId.get(createRequestId);
    if (birth === undefined) {
      return releaseOrphan(
        frame.sessionId,
        frame.tabId,
        frame.registrationId,
      ).then(() => undefined);
    }
    const releaseProvisioned = (): Promise<void> => {
      if (birth.provisioned?.registrationId !== frame.registrationId) {
        return Promise.resolve();
      }
      const keepPrimaryDuringRelease =
        birth.create.profile === "primary" &&
        acceptedProvisioning(birth)?.registrationId === frame.registrationId &&
        !closedPrimaryRegistrationIds.has(frame.registrationId);
      if (keepPrimaryDuringRelease) primaryReleasesInFlight += 1;
      retireBirth(birth, false);
      const pendingRelease = releaseBirth(birth);
      return keepPrimaryDuringRelease
        ? pendingRelease
            .finally(() => options.flushPrimaryRelease())
            .finally(() => {
              primaryReleasesInFlight -= 1;
            })
        : pendingRelease;
    };
    return birth.provisioned === null
      ? birth.settled.then(releaseProvisioned)
      : releaseProvisioned();
  };

  /**
   * Releases the guest at the key that this stream holds no birth for, in
   * this window, and answers the registration it closed. Called synchronously
   * on the frame, so the close is under way before any later frame - a create
   * for the key waits for it.
   */
  const releaseOrphan = (
    sessionId: string,
    tabId: string,
    registrationId: string | null,
  ): Promise<string | null> =>
    holdingDemand(
      options.tabs
        .releaseOrphanTab(options.windowId, {
          hostId: options.hostId,
          sessionId,
          tabId,
          registrationId,
          connectionId: options.connectionId(),
        })
        .then((released) => {
          if (released !== null) {
            options.onTabReleased({
              hostId: options.hostId,
              sessionId,
              tabId,
              registrationId: released,
            });
          }
          return released;
        }),
    );

  /**
   * A restarted host's release by key. A birth this connection created is
   * the host's own fresh guest and is kept; one from an earlier connection is
   * retired, and its guest released with any other orphan at the key.
   */
  const releaseStale = (frame: ReleaseStaleElectronGuestFrame): void => {
    const tabKey = browserViewNativeTabKeyId({
      hostId: options.hostId,
      sessionId: frame.sessionId,
      tabId: frame.tabId,
    });
    const createRequestId = requestIdByTabKey.get(tabKey);
    const birth =
      createRequestId === undefined
        ? undefined
        : birthByRequestId.get(createRequestId);
    let retired: BrowserViewNativeTabCapability | null = null;
    if (birth !== undefined) {
      if (birth.connectionGeneration === connectionGeneration) return;
      retired =
        birth.provisioned === null
          ? null
          : nativeKeyFor(birth, birth.provisioned.registrationId);
      retireBirth(birth, false);
    }
    void releaseOrphan(frame.sessionId, frame.tabId, null)
      .catch((cause: unknown) => {
        log.warn("[browser-sessions] stale electron guest release failed", {
          error: describeLogError(cause),
          sessionId: frame.sessionId,
          tabId: frame.tabId,
        });
        return null;
      })
      .then((released) => {
        // The retired birth's guest may already be gone; its registration is
        // still announced once, as `releaseBirth` would have.
        if (retired !== null && released !== retired.registrationId) {
          options.onTabReleased(retired);
        }
      });
  };

  const checks = new Map<
    string,
    { stamp: string; current: () => boolean; abort: AbortController }
  >();
  async function checkPicture({
    requestId,
    tabId,
    registrationId,
    proof,
    remainingMs,
    frameDocument,
  }: NativePictureCheck): Promise<void> {
    const generation = connectionGeneration;
    const birth = findProvisionedBirthByTabId(birthByRequestId.values(), tabId);
    if (!birth || birth.provisioned?.registrationId !== registrationId) return;
    const deadline = performance.now() + remainingMs;
    const key = registrationId + ":" + proof.kind;
    const valid = () =>
      isCurrentConnection(generation) &&
      performance.now() < deadline &&
      coordinator?.changedSince(tabId, frameDocument, false) === null;
    checks.get(key)?.abort.abort();
    const abort = new AbortController();
    const pending: {
      stamp: string;
      current: () => boolean;
      abort: AbortController;
    } = { stamp: requestId, current: () => false, abort };
    checks.set(key, pending);
    const clear = () => {
      if (checks.get(key) === pending) checks.delete(key);
      abort.abort();
    };
    setTimeout(clear, remainingMs);
    let matched = false;
    try {
      if (valid()) {
        const check = await options.tabs.checkNativePicture?.(
          {
            hostId: options.hostId,
            sessionId: birth.create.sessionId,
            tabId,
            registrationId,
          },
          proof,
          abort.signal,
        );
        if (check && checks.get(key) === pending && valid()) {
          pending.current = () => valid() && check();
          matched = true;
        }
      }
    } catch {
      // A torn-down capture or invalid image is a refusal. Never log the payload.
    }
    if (!matched) clear();
    if (isCurrentConnection(generation))
      options.sendFrame({
        kind: "nativePictureResult",
        hasBinaryPayload: false,
        requestId,
        matched,
      });
  }

  const handleCdpFrame = (frame: CdpRequestFrame): void => {
    if (!connected || disposed) return;
    const generation = connectionGeneration;
    const birth = findProvisionedBirthByTabId(
      birthByRequestId.values(),
      frame.tabId,
    );
    if (
      birth === null ||
      birth.provisioned?.registrationId !== frame.registrationId
    ) {
      sendCdpResult(options, frame.requestId, {
        kind: frame.command.kind,
        ok: false,
        error: {
          kind: "tab_not_found",
          message: "Electron tab incarnation is not active on this desktop.",
          code: null,
        },
      });
      return;
    }
    void dispatchCdp(frame, birth).then((result) => {
      if (!isCurrentConnection(generation)) return;
      sendCdpResult(options, frame.requestId, result);
    });
  };

  async function dispatchCdp(
    request: CdpRequestFrame,
    birth: ElectronTabBirth,
  ): Promise<BrowserCdpResult> {
    const binding: NativeCaptureBinding = {
      sessionId: birth.create.sessionId,
      tabId: birth.create.tabId,
      registrationId: request.registrationId,
    };
    const command = request.command;
    const ingressGeneration = connectionGeneration;
    const pictureKind =
      command.kind === "cdpDispatchTouchEvent" &&
      command.type === "touchStart" &&
      command.touchPoints.length === 1
        ? "touch"
        : command.kind === "cdpDispatchNativeKeyEvent" &&
            command.type !== "keyUp"
          ? "typing"
          : null;
    const key = request.registrationId + ":" + pictureKind;
    const stamp = request.pictureStamp;
    const check =
      stamp && request.target.kind === "root" && pictureKind !== null
        ? checks.get(key)
        : undefined;
    if (check && stamp === check.stamp && pictureKind === "touch")
      checks.delete(key);
    // Check at send time: the guest can navigate or scroll while input waits.
    // Chromium keeps each finger on its original target while the view
    // moves. The document check applies to the entire gesture.
    const refusal = (): string | null => {
      if (
        !isCurrentConnection(ingressGeneration) ||
        remainingInputTime(refusal) <= 0
      )
        return "The input expired before it was sent.";
      if (
        stamp !== undefined &&
        (!check ||
          check.stamp !== stamp ||
          (pictureKind === "typing" && checks.get(key) !== check) ||
          !check.current())
      )
        return NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE;
      if (!("frameDocument" in command) || command.frameDocument === null) {
        return null;
      }
      const changed =
        coordinator === null
          ? "document"
          : coordinator.changedSince(
              binding.tabId,
              command.frameDocument,
              goesToPageBeingLeft(command),
            );
      if (changed === "document")
        return NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE;
      if (
        command.kind === "cdpDispatchTouchEvent" ||
        command.kind === "cdpTouchSelectionHandle" ||
        command.kind === "cdpTouchMenuAction"
      )
        return null;
      return changed === "view" ? NATIVE_POINTER_VIEW_CHANGED_MESSAGE : null;
    };
    remainingInputTime(refusal);
    try {
      return await options.tabs.dispatchElectronTabCdp({
        hostId: options.hostId,
        ...binding,
        target: request.target,
        command,
        sendsFingerPairs: options.sendsFingerPairs(),
        refusal,
      });
    } catch (cause: unknown) {
      return {
        kind: request.command.kind,
        ok: false,
        error: {
          kind: "cdp_error",
          message:
            request.command.kind === "cdpApplyTextEdit"
              ? "The field edit could not be applied."
              : cause instanceof Error
                ? cause.message
                : String(cause),
          code: null,
        },
      };
    }
  }

  const handleViewportFrame = (frame: ElectronViewportRequest): void => {
    if (!connected || disposed) return;
    const generation = connectionGeneration;
    const connectionId = options.connectionId();
    const birth = findProvisionedBirthByTabId(
      birthByRequestId.values(),
      frame.tabId,
    );
    const apply = async (): Promise<
      Extract<
        BrowserSessionsClientFrame,
        { readonly kind: "electronViewportResult" }
      >["result"]
    > => {
      if (
        connectionId === null ||
        birth === null ||
        birth.create.sessionId !== frame.sessionId ||
        birth.provisioned?.registrationId !== frame.registrationId
      ) {
        return {
          ok: false,
          message: "Electron tab incarnation is not active on this desktop.",
        };
      }
      try {
        const viewportInput = {
          hostId: options.hostId,
          sessionId: frame.sessionId,
          tabId: frame.tabId,
          registrationId: frame.registrationId,
          connectionId,
          revision: frame.revision,
          intent: frame.intent,
          geometry: frame.geometry,
          touch: frame.touch,
          remoteHolder: frame.remoteHolder,
          phoneDensity: frame.phoneDensity,
        };
        const reports = options.supportsNativePictures?.() === true;
        let reported = false;
        const reportResize = (notice: BrowserResizedEmbeds) => {
          reported = true;
          if (isCurrentConnection(generation))
            options.sendFrame({
              ...notice,
              tabId: frame.tabId,
              registrationId: frame.registrationId,
            });
        };
        const applied = await options.tabs.applyElectronTabViewport(
          reports && frame.remoteHolder && frame.touch
            ? { ...viewportInput, reportResize }
            : viewportInput,
        );
        // Even an empty landing replaces the old hit regions before its
        // acknowledgement lets the viewer start a new gesture.
        if (reports && !reported)
          reportResize({
            kind: "resizedEmbeds",
            hasBinaryPayload: false,
            revision: frame.revision,
            regions: [],
          });
        const touch =
          frame.touch &&
          (options.tabs.isElectronTabTouchConfirmed?.(viewportInput) ??
            frame.touch);
        return { ok: true, applied, touch };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message.slice(0, 2048)
              : "Viewport resize failed.",
        };
      }
    };
    void apply().then((result) => {
      if (!isCurrentConnection(generation)) return;
      options.sendFrame({
        kind: "electronViewportResult",
        hasBinaryPayload: false,
        requestId: frame.requestId,
        sessionId: frame.sessionId,
        tabId: frame.tabId,
        registrationId: frame.registrationId,
        revision: frame.revision,
        result,
      });
    });
  };

  /**
   * Retires an accepted birth whose guest this desktop destroyed, and tells
   * the home why. The frame goes first: the retire drops the birth's demand,
   * and nothing the home sends can land between the two.
   */
  const reportClosedGuest = (
    birth: ElectronTabBirth,
    reason: ElectronTabGuestClosedReason,
  ): void => {
    const provisioned = acceptedProvisioning(birth);
    if (provisioned === null) return;
    options.sendFrame({
      kind: "electronTabGuestClosed",
      hasBinaryPayload: false,
      sessionId: birth.create.sessionId,
      tabId: birth.create.tabId,
      registrationId: provisioned.registrationId,
      reason,
    });
    retireBirth(birth, true);
  };

  const handleAccepted = (frame: ElectronTabAcceptedFrame): void => {
    const birth = birthByRequestId.get(frame.requestId);
    if (
      birth === undefined ||
      birth.create.sessionId !== frame.sessionId ||
      birth.create.tabId !== frame.tabId
    ) {
      return;
    }
    birth.accepted = frame;
    const closedBeforeAccept = guestsClosedBeforeAccept.get(
      frame.registrationId,
    );
    if (closedBeforeAccept !== undefined) {
      // The host bound a guest this desktop already destroyed.
      guestsClosedBeforeAccept.delete(frame.registrationId);
      reportClosedGuest(birth, closedBeforeAccept);
      return;
    }
    activateAcceptedBirth(birth);
    if (birth.lastStatus !== null) {
      sendCurrentTabState(birth, birth.lastStatus);
    }
    publishAcceptedBirth(birth);
  };

  const retireEveryBirth = (): void => {
    for (const birth of birthByRequestId.values()) {
      rollbackUnacceptedBirth(birth);
    }
  };

  return {
    hasDemand: () => birthByRequestId.size > 0 || releasesInFlight > 0,
    replayBindings: () => {
      for (const birth of birthByRequestId.values()) {
        const provisioned = acceptedProvisioning(birth);
        if (provisioned !== null)
          options.onTabBound(nativeKeyFor(birth, provisioned.registrationId));
      }
    },
    handleFrame: (frame) => {
      switch (frame.kind) {
        case "createElectronTab":
          if (connected && !disposed) void acceptCreate(frame);
          return;
        case "releaseElectronTab":
          if (connected && !disposed) {
            // Wanted until the release is answered: closing the last guest
            // drops its birth's demand, and the owner could otherwise let the
            // stream go before the release's flush and answer had run.
            void holdingDemand(
              release(frame).finally(() => {
                options.onReleaseSettled(frame);
              }),
            );
          }
          return;
        case "releaseStaleElectronGuest":
          if (connected && !disposed) releaseStale(frame);
          return;
        case "electronTabAccepted":
          if (connected && !disposed) handleAccepted(frame);
          return;
        case "electronTabSeedResult":
          if (connected && !disposed) {
            waitingAddresses.get(frame.requestId)?.(frame);
          }
          return;
        case "checkNativePicture":
          if (connected && !disposed) void checkPicture(frame);
          return;
        case "cdpRequest":
          handleCdpFrame(frame);
          return;
        case "electronViewportRequest":
          handleViewportFrame(frame);
          return;
        case "startNativeCapture":
          if (connected && !disposed) handleStartCapture(frame);
          return;
        case "stopNativeCapture":
          coordinator?.handleStop(frame);
          return;
        case "electronDialogOwner":
          if (connected && !disposed && capturableBirth(frame) !== null) {
            nativeCapture?.port.setNativeTabDialogOwner(
              captureKeyFor(frame),
              frame.dialogId,
              frame.owner,
            );
          }
          return;
        case "answerElectronDialog":
          // A dialog that is no longer open drops its answer.
          if (connected && !disposed && capturableBirth(frame) !== null) {
            nativeCapture?.port.answerNativeTabDialog(
              captureKeyFor(frame),
              frame.dialogId,
              frame.accept,
              frame.promptText,
            );
          }
          return;
        case "resetNativeInput":
          // Synchronous, so every `cdpRequest` handled after it waits for the
          // renewed debugger. A stale registration resets nothing.
          if (connected && !disposed && capturableBirth(frame) !== null) {
            nativeCapture?.port.resetNativeTabInput(captureKeyFor(frame));
          }
          return;
        default:
          return;
      }
    },
    liveTabs: () =>
      Array.from(birthByRequestId.values()).flatMap((birth) => {
        const provisioned = birth.provisioned;
        return provisioned === null || birthStatus(birth) === "retired"
          ? []
          : [provisioned];
      }),
    isReleasingPrimaryTab: () => !disposed && primaryReleasesInFlight > 0,
    hasLivePrimaryTab: () => {
      if (disposed) return false;
      if (primaryReleasesInFlight > 0) return true;
      for (const birth of birthByRequestId.values()) {
        const accepted = acceptedProvisioning(birth);
        if (
          birth.create.profile === "primary" &&
          accepted !== null &&
          !closedPrimaryRegistrationIds.has(accepted.registrationId)
        ) {
          return true;
        }
      }
      return false;
    },
    retireClosedPrimaryRegistration: (capability) => {
      if (capability.hostId !== options.hostId) return;
      const birth = findProvisionedBirth(
        birthByRequestId.values(),
        options.hostId,
        capability.sessionId,
        capability.tabId,
      );
      if (
        birth === null ||
        birth.create.profile !== "primary" ||
        birth.provisioned?.registrationId !== capability.registrationId
      ) {
        return;
      }
      closedPrimaryRegistrationIds.add(capability.registrationId);
    },
    reportGuestClosed: (capability, reason) => {
      if (disposed || !connected || capability.hostId !== options.hostId) {
        return;
      }
      const birth = findProvisionedBirth(
        birthByRequestId.values(),
        options.hostId,
        capability.sessionId,
        capability.tabId,
      );
      if (birth?.provisioned?.registrationId !== capability.registrationId) {
        return;
      }
      const status = birthStatus(birth);
      if (status === "accepted") {
        reportClosedGuest(birth, reason);
      } else if (status === "provisioned") {
        guestsClosedBeforeAccept.set(capability.registrationId, reason);
      }
    },
    isTabViewed: (tabId) => {
      for (const birth of birthByRequestId.values()) {
        if (birth.create.tabId !== tabId) continue;
        if (birthStatus(birth) === "retired") continue;
        return birth.lastStatus?.viewed ?? false;
      }
      return null;
    },
    connect: () => {
      if (!disposed) connected = true;
    },
    disconnect: () => {
      connected = false;
      connectionGeneration += 1;
      for (const check of checks.values()) check.abort.abort();
      checks.clear();
      coordinator?.retireAll();
      releaseWaitingAddresses();
      retireEveryBirth();
      closedPrimaryRegistrationIds.clear();
      guestsClosedBeforeAccept.clear();
    },
    closeEveryGuest: () => {
      for (const birth of Array.from(birthByRequestId.values())) {
        retireBirth(birth, false);
        void releaseBirth(birth).catch(() => undefined);
      }
    },
    dispose: () => {
      disposed = true;
      connected = false;
      connectionGeneration += 1;
      for (const check of checks.values()) check.abort.abort();
      checks.clear();
      coordinator?.dispose();
      disposeCaptureSubscriptions?.();
      disposeCaptureSubscriptions = null;
      disposeTypedAddressSource?.();
      disposeTypedAddressSource = null;
      releaseWaitingAddresses();
      retireEveryBirth();
      closedPrimaryRegistrationIds.clear();
      guestsClosedBeforeAccept.clear();
      disposeStatusSubscription?.();
      disposeStatusSubscription = null;
      disposeTransferSubscription?.();
      disposeTransferSubscription = null;
    },
  };
}

/** What this desktop's producer can send: JPEG, up to the wire's ceiling. */
const NATIVE_CAPTURE_CAPABILITY = {
  formats: ["jpeg" as const],
  maxFrameBytes: NATIVE_CAPTURE_MAX_FRAME_BYTES,
};

function sendTabState(
  options: ElectronTabsOptions,
  birth: ElectronTabBirth,
  change: BrowserViewNativeTabReading,
): void {
  const provisioned = acceptedProvisioning(birth);
  if (provisioned === null) return;
  options.sendFrame({
    kind: "electronTabState",
    hasBinaryPayload: false,
    registrationId: provisioned.registrationId,
    sessionId: birth.create.sessionId,
    tabId: birth.create.tabId,
    url: change.url,
    title: change.title,
    status: electronTabStateStatus(change.status),
    // The manager's own reading, not an inference: `viewed` is whether a tile
    // is showing this guest right now, which is a fact of the entry (surface
    // bound and visible) rather than of a lease object on the far side of an
    // IPC boundary.
    viewed: change.viewed,
    inUse: change.inUse,
    userActivated: change.userActivated,
  });
}

function sendCdpResult(
  options: ElectronTabsOptions,
  requestId: string,
  result: BrowserCdpResult,
): void {
  options.sendFrame({
    kind: "cdpResult",
    hasBinaryPayload: false,
    requestId,
    result,
  });
}

function sendCreateFailure(
  options: ElectronTabsOptions,
  frame: CreateElectronTabFrame,
  code: Extract<
    BrowserSessionsClientFrame,
    { readonly kind: "electronTabCreateFailed" }
  >["code"],
  message: string,
): void {
  options.sendFrame(createFailureFrame(frame, code, message));
}

function createFailureFrame(
  frame: CreateElectronTabFrame,
  code: Extract<
    BrowserSessionsClientFrame,
    { readonly kind: "electronTabCreateFailed" }
  >["code"],
  message: string,
): Extract<
  BrowserSessionsClientFrame,
  { readonly kind: "electronTabCreateFailed" }
> {
  return {
    kind: "electronTabCreateFailed",
    hasBinaryPayload: false,
    requestId: frame.requestId,
    sessionId: frame.sessionId,
    tabId: frame.tabId,
    code,
    message,
  };
}

function sameNativeKey(
  key: BrowserViewNativeTabKey,
  hostId: string,
  sessionId: string,
  tabId: string,
): boolean {
  return (
    key.hostId === hostId && key.sessionId === sessionId && key.tabId === tabId
  );
}

function findProvisionedBirthByTabId(
  births: Iterable<ElectronTabBirth>,
  tabId: string,
): ElectronTabBirth | null {
  for (const birth of births) {
    if (
      !birth.cancelled &&
      birth.create.tabId === tabId &&
      birth.provisioned !== null
    ) {
      return birth;
    }
  }
  return null;
}

function findProvisionedBirth(
  births: Iterable<ElectronTabBirth>,
  hostId: string,
  sessionId: string,
  tabId: string,
): ElectronTabBirth | null {
  for (const birth of births) {
    if (
      birth.provisioned !== null &&
      !birth.cancelled &&
      birth.provisioned.hostId === hostId &&
      birth.create.sessionId === sessionId &&
      birth.create.tabId === tabId
    ) {
      return birth;
    }
  }
  return null;
}

function sameCreate(
  left: CreateElectronTabFrame,
  right: CreateElectronTabFrame,
): boolean {
  return (
    left.requestId === right.requestId &&
    left.sessionId === right.sessionId &&
    left.tabId === right.tabId &&
    left.requestedUrl === right.requestedUrl &&
    left.reason === right.reason &&
    left.profile === right.profile &&
    JSON.stringify(left.seedStorageState) ===
      JSON.stringify(right.seedStorageState)
  );
}

/**
 * `move` joins `restore` as the belt for a birth that outlived the transferred
 * event that should have retired it - a window that moved a tab away still
 * remembers it, and the move back must not be refused for that. The birth
 * retirement is the load-bearing half: `retireBirth` deletes the tab key
 * outright, so a transfer this window HEARD never reaches this gate at all.
 */
function canReplaceElectronTabBirth(
  frame: CreateElectronTabFrame,
  previous: ElectronTabBirth | undefined,
): boolean {
  if (frame.reason !== "restore" && frame.reason !== "move") return false;
  return previous !== undefined && acceptedProvisioning(previous) !== null;
}

function electronTabStateStatus(status: BrowserViewNativeTabReading["status"]) {
  if (status === "dead") return "crashed" as const;
  if (status === "loading") return "navigating" as const;
  return "ready" as const;
}

function identityMessage(frame: CreateElectronTabFrame): string {
  return `Electron tab identity violation for request ${frame.requestId}, session ${frame.sessionId}, tab ${frame.tabId}.`;
}
