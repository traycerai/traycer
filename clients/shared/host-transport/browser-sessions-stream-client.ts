import {
  BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV210Schema,
  browserSessionsServerFrameV28Schema,
  BROWSER_SESSIONS_NATIVE_INPUT_MINOR,
  BROWSER_SESSIONS_PERSON_USE_MINOR,
  BROWSER_SESSIONS_PHONE_DENSITY_MINOR,
  BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR,
  browserSessionsServerFrameV21Schema,
  browserSessionsServerFrameV23Schema,
  browserSessionsServerFrameV24Schema,
  BROWSER_SESSIONS_TYPED_ADDRESS_LOGINS_MINOR,
  projectBrowserSessionsClientFrameToV212,
  projectBrowserSessionsClientFrameToV214,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  projectBrowserSessionsClientFrameToV25,
  projectBrowserSessionsClientFrameToV26,
  projectBrowserSessionsClientFrameToV27,
  projectBrowserSessionsClientFrameToV28,
  projectBrowserSessionsClientFrameToV29,
  type BrowserForgetRemotePartitionCookies,
  type BrowserRemotePartitionCookiesDelta,
  type BrowserRemotePartitionCookiesSnapshot,
  type BrowserSessionInfo,
  type BrowserSessionInfoV24,
  type BrowserSessionsClientFrame,
  type BrowserSessionsOpenRequest,
  type BrowserSessionsServerFrame,
  type BrowserSessionsServerFrameV24,
  type BrowserSessionsServerFrameV210,
  type BrowserSessionsServerFrameV28,
  type BrowserTabInfo,
  type BrowserTabInfoV24,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

/** From this minor on a host sends two fingers that move together in one step. */
const BROWSER_SESSIONS_FINGER_PAIR_MINOR = 13;

export interface BrowserSessionsStreamCallbacks {
  /**
   * One validated `browser.sessions` server frame. Handed over whole rather
   * than as a per-kind callback set: the stream's 15 kinds are consumed by a
   * single coordinator reducer, not by 15 independent listeners.
   *
   * Always in the LIVE frame shape, whichever minor was negotiated, and a
   * frame this client answers by itself arrives through the same callback so
   * a consumer has a single place to correlate against.
   */
  readonly onServerFrame: (frame: BrowserSessionsServerFrame) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

/** A desktop window can offer its open connection for a confirmed Remove all. */
export type RegisterLoginRemoval = (
  send: () => boolean,
) => { dispose(): void } | null;

export type BrowserSessionsStreamClientOptions = BrowserSessionsOpenRequest & {
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: BrowserSessionsStreamCallbacks;
  readonly registerLoginRemoval?: RegisterLoginRemoval | undefined;
};

/**
 * Typed wrapper over one `browser.sessions` subscription. `scope` is the
 * stream's sole authorization and routing scope, so one client speaks for one
 * epic's whole browser inventory, or for the device's epic-less `independent`
 * one - never for both.
 *
 * It has only `sendClientFrame`: request correlation (an `openTab` awaiting its
 * `openTabResult`, an `attachTab` or a `closeTab` awaiting its `actionAck`)
 * lives in the GUI's coordinator, which is the thing that owns the pending
 * maps and the timeouts. Adding a request method here would put half of one
 * correlation on each side of the process boundary the desktop draws through
 * this client.
 *
 * ## Many minors, one caller-facing shape
 *
 * Callers pass the live `scope` options and receive live frames. Everything
 * minor-dependent - which schema parses a server frame, what happens to a
 * client frame an older minor has no spelling for - is decided HERE, per
 * session, off `session.getNegotiatedSchemaVersion()`.
 *
 * Per session rather than per client, and that is the whole reason the
 * selection sits in this file: several inventories can be open at once (an
 * epic's, the device's, a PiP fleet's, one per host) and a reconnect can
 * renegotiate one of them against a different host incarnation while its
 * siblings keep the version they had. Parsing at a sibling session's version is
 * exactly the skew this placement prevents.
 */
export class BrowserSessionsStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: BrowserSessionsStreamCallbacks;
  private closed: boolean;
  private removal: { dispose(): void } | null = null;

  constructor(options: BrowserSessionsStreamClientOptions) {
    const { wsStreamClient, callbacks, ...openRequest } = options;
    this.callbacks = callbacks;
    this.closed = false;
    this.session = wsStreamClient.subscribe("browser.sessions", {
      scope: openRequest.scope,
    });
    this.session.onServerFrame((envelope) => {
      this.handleServerFrame(envelope);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      this.removal?.dispose();
      this.removal = null;
      if (!this.closed && status === "open" && options.registerLoginRemoval) {
        // A reconnect on this same client is a different delivery target.
        const registration = options.registerLoginRemoval(() => {
          if (!registration || this.removal !== registration) return false;
          this.sendClientFrame({
            kind: "forgetLogins",
            hasBinaryPayload: false,
          });
          return this.removal === registration;
        });
        this.removal = registration;
      }
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  supportsDemandPlacement(): boolean {
    return this.supportsV2Minor(2);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.3`, so the desktop may
   * declare native capture on it. `false` until the handshake settles: a
   * declaration has to wait for the line that can carry it.
   */
  supportsNativeCapture(): boolean {
    return this.supportsV2Minor(3);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.4`, so a remote
   * desktop may declare jar-free lifecycle readiness and request per-window
   * placement. `false` until the handshake settles.
   */
  supportsRemoteDesktopPlacement(): boolean {
    return this.supportsV2Minor(4);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.5`, so a client may
   * send `reopenTabHere` and read `nativePlacement`. `false` until the
   * handshake settles.
   */
  supportsReopenTabHere(): boolean {
    return this.supportsV2Minor(5);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.6`, so a remote
   * desktop may write back cookies and forgets for its remote partition.
   * `false` until the handshake settles.
   */
  supportsRemotePartitionCookieWriteBack(): boolean {
    return this.supportsV2Minor(6);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.7`, so the home
   * answers a named removal, of the primary jar or of a remote partition,
   * once it holds it. `false` until the handshake settles.
   */
  supportsRemovalAnswers(): boolean {
    return this.supportsV2Minor(7);
  }

  /**
   * Whether this session negotiated `browser.sessions@2.15`, so the home
   * answers `electronTabSeedRequest`. `false` until the handshake settles.
   */
  supportsTypedAddressLogins(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_TYPED_ADDRESS_LOGINS_MINOR);
  }

  sendRemotePartitionCookiesSnapshot(
    snapshot: BrowserRemotePartitionCookiesSnapshot,
  ): boolean {
    if (this.closed || !this.supportsRemotePartitionCookieWriteBack()) {
      return false;
    }
    this.sendClientFrame({
      kind: "remotePartitionCookiesSnapshot",
      hasBinaryPayload: false,
      cookies: snapshot.cookies,
      capturedAt: snapshot.capturedAt,
    });
    return true;
  }

  sendRemotePartitionCookiesDelta(
    delta: BrowserRemotePartitionCookiesDelta,
    justUsed: boolean,
  ): boolean {
    if (this.closed || !this.supportsRemotePartitionCookieWriteBack()) {
      return false;
    }
    this.sendClientFrame({
      kind: "remotePartitionCookiesDelta",
      hasBinaryPayload: false,
      domain: delta.domain,
      cookies: delta.cookies,
      removedKeys: delta.removedKeys,
      capturedAt: delta.capturedAt,
      removalId: delta.removalId,
      justUsed,
    });
    return true;
  }

  sendForgetRemotePartitionCookies(
    forget: BrowserForgetRemotePartitionCookies,
  ): boolean {
    if (this.closed || !this.supportsRemotePartitionCookieWriteBack()) {
      return false;
    }
    this.sendClientFrame({
      kind: "forgetRemotePartitionCookies",
      hasBinaryPayload: false,
      forgottenAt: forget.forgottenAt,
      writerId: forget.writerId,
    });
    return true;
  }

  /**
   * Tells the home a `releaseElectronTab` it sent has settled, after every
   * write-back the released tab's remote partition owed went out on this
   * connection. `false` below `@2.6`, which has no such frame.
   */
  sendRemotePartitionReleaseFlushed(release: {
    readonly sessionId: string;
    readonly tabId: string;
    readonly registrationId: string;
  }): boolean {
    if (this.closed || !this.supportsRemotePartitionCookieWriteBack()) {
      return false;
    }
    this.sendClientFrame({
      kind: "remotePartitionReleaseFlushed",
      hasBinaryPayload: false,
      sessionId: release.sessionId,
      tabId: release.tabId,
      registrationId: release.registrationId,
    });
    return true;
  }

  private supportsV2Minor(minMinor: number): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 || (version.major === 2 && version.minor >= minMinor))
    );
  }

  supportsNativeBrowserShape(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_NATIVE_INPUT_MINOR);
  }

  supportsSharedAgentInput(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR);
  }

  supportsPhoneDensity(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_PHONE_DENSITY_MINOR);
  }

  supportsNativePictures(): boolean {
    return this.servesV2Minor(16);
  }

  supportsDesktopTouch(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR);
  }

  /** Whether the host sends two fingers that move together in one step. */
  sendsFingerPairs(): boolean {
    return this.supportsV2Minor(BROWSER_SESSIONS_FINGER_PAIR_MINOR);
  }

  supportsHybridIdentity(): boolean {
    return this.supportsV2Minor(8);
  }

  sendClientFrame(frame: BrowserSessionsClientFrame): void {
    if (this.closed) return;
    if (
      (frame.kind === "electronTabLifecycleReadyOnDemand" ||
        frame.kind === "requestSnapshot") &&
      !this.supportsDemandPlacement()
    )
      return;
    if (
      frame.kind === "remoteDesktopLifecycleReady" &&
      !this.supportsRemoteDesktopPlacement()
    )
      return;
    if (
      (frame.kind === "remotePartitionCookiesSnapshot" ||
        frame.kind === "remotePartitionCookiesDelta" ||
        frame.kind === "forgetRemotePartitionCookies" ||
        frame.kind === "remotePartitionReleaseFlushed" ||
        frame.kind === "electronTabGuestClosed") &&
      !this.supportsRemotePartitionCookieWriteBack()
    )
      return;
    if (
      frame.kind === "openTabOnWindow" &&
      !this.supportsRemoteDesktopPlacement()
    ) {
      this.callbacks.onServerFrame({
        kind: "openTabOnWindowResult",
        hasBinaryPayload: false,
        requestId: frame.requestId,
        result: {
          ok: false,
          placement: "not_accepted",
          reason: "Remote desktop placement requires a newer host.",
        },
      });
      return;
    }
    if (frame.kind === "reopenTabHere" && !this.supportsReopenTabHere()) {
      this.callbacks.onServerFrame({
        kind: "reopenTabHereResult",
        hasBinaryPayload: false,
        requestId: frame.requestId,
        result: {
          ok: false,
          reason: "no_runtime",
        },
      });
      return;
    }
    if (
      frame.kind === "retryCrashedTab" &&
      !this.supportsNativeBrowserShape()
    ) {
      this.callbacks.onServerFrame({
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: frame.requestId,
        ok: false,
        reason: "Update this computer to retry this tab.",
      });
      return;
    }
    const version = this.session.getNegotiatedSchemaVersion();
    const viewportSupported =
      version !== null &&
      (version.major > 2 || (version.major === 2 && version.minor >= 1));
    if (
      !viewportSupported &&
      (frame.kind === "setViewport" ||
        frame.kind === "reportViewport" ||
        frame.kind === "electronViewportResult")
    ) {
      if (frame.kind === "setViewport")
        this.callbacks.onServerFrame({
          kind: "actionAck",
          hasBinaryPayload: false,
          requestId: frame.requestId,
          ok: false,
          reason: "Update this host to change browser dimensions.",
        });
      return;
    }
    if (
      (frame.kind === "nativePictureResult" ||
        frame.kind === "resizedEmbeds") &&
      !this.supportsNativePictures()
    )
      return;
    const wire = this.servesV2Minor(BROWSER_SESSIONS_TYPED_ADDRESS_LOGINS_MINOR)
      ? frame
      : this.servesV2Minor(BROWSER_SESSIONS_PERSON_USE_MINOR)
        ? projectBrowserSessionsClientFrameToV214(frame)
        : this.servesV2Minor(BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR)
          ? projectBrowserSessionsClientFrameToV212(frame)
          : this.servesV2Minor(9)
            ? projectBrowserSessionsClientFrameToV29(frame)
            : this.servesV2Minor(8)
              ? projectBrowserSessionsClientFrameToV28(frame)
              : this.servesV2Minor(7)
                ? projectBrowserSessionsClientFrameToV27(frame)
                : this.servesV2Minor(6)
                  ? projectBrowserSessionsClientFrameToV26(frame)
                  : this.servesV2Minor(5)
                    ? projectBrowserSessionsClientFrameToV25(frame)
                    : this.servesV2Minor(4)
                      ? projectBrowserSessionsClientFrameToV24(frame)
                      : this.servesV2Minor(3)
                        ? projectBrowserSessionsClientFrameToV23(frame)
                        : projectBrowserSessionsClientFrameToV22(frame);
    if (wire !== null) this.session.sendClientFrame(wire, null);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.removal?.dispose();
    this.removal = null;
    this.session.close();
  }

  /**
   * Whether this session may carry additions from `browser.sessions@2.<minMinor>`.
   *
   * `null` - the handshake has not settled, or a drop cleared it - reads as the
   * live line, and nothing is lost by that: the transport drops an outbound
   * frame unless the session is subscribed, which is a state it only reaches
   * after recording the negotiated version, and no server frame can arrive
   * before it either.
   */
  private servesV2Minor(minMinor: number): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version === null ||
      version.major > 2 ||
      (version.major === 2 && version.minor >= minMinor)
    );
  }

  private handleServerFrame(envelope: StreamFrameEnvelope): void {
    if (this.servesV2Minor(5)) {
      const parsed = (
        this.servesV2Minor(BROWSER_SESSIONS_PHONE_DENSITY_MINOR)
          ? browserSessionsServerFrameSchema
          : this.servesV2Minor(9)
            ? browserSessionsServerFrameV210Schema
            : browserSessionsServerFrameV28Schema
      ).safeParse(envelope);
      if (!parsed.success) {
        this.warnMalformedFrame(envelope, parsed.error.issues);
        return;
      }
      if (
        (parsed.data.kind === "desktopIdentityHybridChallenge" &&
          !this.servesV2Minor(8)) ||
        (parsed.data.kind === "desktopIdentityChallenge" &&
          this.servesV2Minor(8))
      )
        return;
      this.callbacks.onServerFrame(
        this.servesV2Minor(BROWSER_SESSIONS_PHONE_DENSITY_MINOR)
          ? browserSessionsServerFrameSchema.parse(parsed.data)
          : this.servesV2Minor(9)
            ? liftBrowserSessionsServerFrameFromV210(
                browserSessionsServerFrameV210Schema.parse(parsed.data),
              )
            : liftBrowserSessionsServerFrameFromV28(
                browserSessionsServerFrameV28Schema.parse(parsed.data),
              ),
      );
      return;
    }
    const legacySchema = this.servesV2Minor(4)
      ? browserSessionsServerFrameV24Schema
      : this.servesV2Minor(3)
        ? browserSessionsServerFrameV23Schema
        : browserSessionsServerFrameV21Schema;
    const parsed = legacySchema.safeParse(envelope);
    if (!parsed.success) {
      this.warnMalformedFrame(envelope, parsed.error.issues);
      return;
    }
    this.callbacks.onServerFrame(
      liftBrowserSessionsServerFrameFromV24(parsed.data),
    );
  }

  /**
   * Log the frame kind and issue paths only - never the raw envelope or
   * `parsed.error`, which carry page URLs, titles and captured storage state
   * inside whichever field failed to validate.
   */
  private warnMalformedFrame(
    envelope: StreamFrameEnvelope,
    issues: readonly { readonly path: PropertyKey[] }[],
  ): void {
    const issuePaths = issues
      .map((issue) => (issue.path.length > 0 ? issue.path.join(".") : "(root)"))
      .join(", ");
    console.warn(
      `[stream] browser.sessions frame failed schema validation (kind=${envelope.kind}, issues=[${issuePaths}]); dropping frame`,
    );
  }
}

function liftTabInfoFromV24(tab: BrowserTabInfoV24): BrowserTabInfo {
  return { ...tab, nativePlacement: null, agentDriven: false };
}

function liftSessionInfoFromV24(
  session: BrowserSessionInfoV24,
): BrowserSessionInfo {
  return {
    ...session,
    tabs: session.tabs.map(liftTabInfoFromV24),
    // A host below 2.5 records no opener; read as an agent's, so nothing
    // offered only on a person's own session appears for it.
    openedBy: "agent",
  };
}

function liftBrowserSessionsServerFrameFromV24(
  frame: BrowserSessionsServerFrameV24,
): BrowserSessionsServerFrame {
  switch (frame.kind) {
    case "snapshot":
      return {
        ...frame,
        sessions: frame.sessions.map(liftSessionInfoFromV24),
      };
    case "sessionCreated":
    case "sessionUpdated":
      return {
        ...frame,
        session: liftSessionInfoFromV24(frame.session),
      };
    case "viewportState":
      return { ...frame, touch: false };
    case "electronViewportRequest":
      return {
        ...frame,
        touch: false,
        remoteHolder: false,
        phoneDensity: false,
      };
    default:
      return frame;
  }
}

function liftBrowserSessionsServerFrameFromV210(
  frame: BrowserSessionsServerFrameV210,
): BrowserSessionsServerFrame {
  if (frame.kind !== "electronViewportRequest") return frame;
  return { ...frame, phoneDensity: false };
}

function liftBrowserSessionsServerFrameFromV28(
  frame: BrowserSessionsServerFrameV28,
): BrowserSessionsServerFrame {
  switch (frame.kind) {
    case "snapshot":
      return {
        ...frame,
        sessions: frame.sessions.map((session) => ({
          ...session,
          tabs: session.tabs.map((tab) => ({ ...tab, agentDriven: false })),
        })),
      };
    case "sessionCreated":
    case "sessionUpdated":
      return {
        ...frame,
        session: {
          ...frame.session,
          tabs: frame.session.tabs.map((tab) => ({
            ...tab,
            agentDriven: false,
          })),
        },
      };
    case "viewportState":
      return { ...frame, touch: false };
    case "electronViewportRequest":
      return {
        ...frame,
        touch: false,
        remoteHolder: false,
        phoneDensity: false,
      };
    default:
      return frame;
  }
}
