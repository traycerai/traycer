import {
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV28Schema,
  BROWSER_SESSIONS_NATIVE_INPUT_MINOR,
  browserSessionsServerFrameV21Schema,
  browserSessionsServerFrameV23Schema,
  browserSessionsServerFrameV24Schema,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  projectBrowserSessionsClientFrameToV25,
  projectBrowserSessionsClientFrameToV26,
  projectBrowserSessionsClientFrameToV27,
  projectBrowserSessionsClientFrameToV28,
  type BrowserForgetRemotePartitionCookies,
  type BrowserRemotePartitionCookiesDelta,
  type BrowserRemotePartitionCookiesSnapshot,
  type BrowserSessionInfo,
  type BrowserSessionInfoV24,
  type BrowserSessionsClientFrame,
  type BrowserSessionsOpenRequest,
  type BrowserSessionsServerFrame,
  type BrowserSessionsServerFrameV24,
  type BrowserSessionsServerFrameV28,
  type BrowserTabInfo,
  type BrowserTabInfoV24,
} from "@traycer/protocol/host/browser/contracts";
import { browserSessionsServerFrameSchemaV10 } from "@traycer/protocol/host/browser/contracts-v1";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
  liftBrowserSessionsServerFrameFromV10,
  projectBrowserSessionsClientFrameToV10,
  subscribeAtScopeAddressedBrowserVersion,
} from "./browser-contracts-v1-bridge";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

export interface BrowserSessionsStreamCallbacks {
  /**
   * One validated `browser.sessions` server frame. Handed over whole rather
   * than as a per-kind callback set: the stream's 15 kinds are consumed by a
   * single coordinator reducer, not by 15 independent listeners.
   *
   * Always in the LIVE frame shape, whichever major was negotiated - a `@1`
   * frame is lifted before it gets here (see `browser-contracts-v1-bridge`),
   * and the one frame this client answers by itself arrives through the same
   * callback so a consumer has a single place to correlate against.
   */
  readonly onServerFrame: (frame: BrowserSessionsServerFrame) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export type BrowserSessionsStreamClientOptions = BrowserSessionsOpenRequest & {
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: BrowserSessionsStreamCallbacks;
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
 * ## Two majors, one caller-facing shape
 *
 * `browser.sessions` is served on `@1.0` (what the v1.3.0 release shipped,
 * addressed by `epicId`) and `@2.x` (the live line, addressed by a scope). This
 * client speaks both and hides the difference completely: callers pass the live
 * `scope` options and receive live frames, and everything version-dependent -
 * which open request goes on the wire, which schema parses a server frame, what
 * happens to a client frame `@1` has no spelling for - is decided HERE, per
 * session, off `session.getNegotiatedSchemaVersion()`.
 *
 * Per session rather than per client, and that is the whole reason the
 * selection sits in this file: several inventories can be open at once (an
 * epic's, the device's, a PiP fleet's, one per host) and a reconnect can
 * renegotiate one of them against a different host incarnation while its
 * siblings keep the version they had. Parsing at a sibling session's version is
 * exactly the skew this placement prevents.
 *
 * The independent scope uses the newest compatible minor. A @1 host refuses
 * its strict scope-shaped request, so it cannot open an unrelated inventory.
 */
export class BrowserSessionsStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: BrowserSessionsStreamCallbacks;
  private closed: boolean;

  constructor(options: BrowserSessionsStreamClientOptions) {
    const { wsStreamClient, callbacks, ...openRequest } = options;
    this.callbacks = callbacks;
    this.closed = false;
    this.session = openSessionsSubscription(wsStreamClient, openRequest.scope);
    this.session.onServerFrame((envelope) => {
      this.handleServerFrame(envelope);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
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
    if (!this.servingFrozenLine()) {
      const wire = this.servesV2Minor(9)
        ? frame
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
      return;
    }
    const projected = projectBrowserSessionsClientFrameToV10(frame);
    if (projected.kind === "frame") {
      this.session.sendClientFrame(projected.frame, null);
      return;
    }
    if (projected.kind === "ignored") return;
    // `attachTab` / `moveTab` reach a host that has no such frame. Sending one
    // is worse than useless - the frozen schema is `.strict()`, so a v1.3.0
    // host drops it at the parse and the coordinator's pending request waits
    // out its timeout with no answer at all. Answering here instead keeps the
    // one guarantee every request frame on this stream has: exactly one
    // `actionAck`, and a refusal carries the reason a user is shown.
    this.callbacks.onServerFrame({
      kind: "actionAck",
      hasBinaryPayload: false,
      requestId: projected.requestId,
      ok: false,
      reason: BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  /**
   * Whether this session negotiated the frozen `@1` line.
   *
   * `null` - the handshake has not settled, or a drop cleared it - reads as the
   * LIVE line, and nothing is lost by that: the transport drops an outbound
   * frame unless the session is subscribed, which is a state it only reaches
   * after recording the negotiated version, and no server frame can arrive
   * before it either.
   */
  private servingFrozenLine(): boolean {
    return this.session.getNegotiatedSchemaVersion()?.major === 1;
  }

  /**
   * Whether this session may carry additions from `browser.sessions@2.<minMinor>`.
   * `null` reads as the live line, for the reason {@link servingFrozenLine} gives.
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
    if (this.servingFrozenLine()) {
      const parsedV10 = browserSessionsServerFrameSchemaV10.safeParse(envelope);
      if (!parsedV10.success) {
        this.warnMalformedFrame(envelope, parsedV10.error.issues);
        return;
      }
      this.callbacks.onServerFrame(
        liftBrowserSessionsServerFrameFromV10(parsedV10.data),
      );
      return;
    }
    if (this.servesV2Minor(5)) {
      const parsed = (
        this.servesV2Minor(9)
          ? browserSessionsServerFrameSchema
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
        this.servesV2Minor(9)
          ? browserSessionsServerFrameSchema.parse(parsed.data)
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

function openSessionsSubscription(
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
  scope: HostResourceScope,
): IStreamSession {
  if (scope.kind === "independent") {
    return subscribeAtScopeAddressedBrowserVersion(
      wsStreamClient,
      "browser.sessions",
      { scope },
    );
  }
  // Read at each wire subscribe, including the re-declare after a reconnect,
  // because the major is a property of the CONNECTION: a reconnect can land on
  // a different host incarnation, and the request has to be re-shaped for
  // whatever that one serves rather than for whatever the first one did.
  const epicId = scope.epicId;
  return wsStreamClient.subscribeWithParamsProvider(
    "browser.sessions",
    (onWireVersion) => (onWireVersion?.major === 1 ? { epicId } : { scope }),
  );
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
      return { ...frame, touch: false, remoteHolder: false };
    default:
      return frame;
  }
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
      return { ...frame, touch: false, remoteHolder: false };
    default:
      return frame;
  }
}
