import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type { StreamContinuity } from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  BrowserSessionsServerFrame,
  BrowserSessionsUxClientFrame,
  BrowserSessionsUxServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { isBrowserSessionsJarServerFrame } from "@traycer/protocol/host/browser/contracts";
import { BrowserSessionsStreamClient } from "@traycer-clients/shared/host-transport/browser-sessions-stream-client";
import type {
  BrowserSessionsLifecycle,
  BrowserSessionsStreamKey,
  BrowserViewBridge,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import {
  browserSessionsError,
  browserSessionsLifecycle,
  BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE,
  isBrowserSessionsRefusedByMain,
} from "@traycer-clients/shared/platform/browser-view";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { appLogger } from "@/lib/logger";

export interface BrowserSessionsStatus {
  readonly lifecycle: BrowserSessionsLifecycle;
  readonly errorMessage: string | null;
  readonly continuity: StreamContinuity;
  readonly remoteDesktopPlacementPending: boolean;
  /** Whether the connection negotiated `reopenTabHere` (`browser.sessions@2.5`). */
  readonly supportsReopenTabHere: boolean;
  readonly supportsNativeBrowserShape?: boolean;
  /** Whether the host admits every viewer's input while an agent acts (`browser.sessions@2.10`). */
  readonly supportsSharedAgentInput?: boolean;
}

export interface BrowserSessionsSessionCallbacks {
  readonly onStatus: (status: BrowserSessionsStatus) => void;
  readonly onFrame: (frame: BrowserSessionsUxServerFrame) => void;
  readonly onTabBound: (capability: BrowserViewNativeTabCapability) => void;
  readonly onTabReleased: (capability: BrowserViewNativeTabCapability) => void;
  /**
   * Main freed a place in the window's allowance with a refusal this session
   * keeps from {@link onStatus}.
   */
  readonly onPlaceFreed: () => void;
}

interface BrowserSessionsStream {
  send(frame: BrowserSessionsUxClientFrame): void;
  close(): void;
}

export interface BrowserSessionsSession extends BrowserSessionsStream {
  /**
   * A place may have freed in main: a stream this renderer holds itself,
   * because main turned it away, is offered to main again.
   */
  askMainAgain(): void;
}

export interface BrowserSessionsSessionArgs {
  readonly key: BrowserSessionsStreamKey;
  /**
   * Whether this renderer knows who it is signed in as yet. NOT sent to main,
   * which reads the signed-in user from the desktop auth session it owns; it
   * only decides whether asking is worth an IPC.
   */
  readonly userId: string | null;
  readonly browserView: BrowserViewBridge | null;
  /** Whether the stream goes to this machine's own host, which only main opens. */
  readonly isOwnHost: boolean;
  readonly openTransport: (hostId: string) => DurableStreamTransport;
  readonly callbacks: BrowserSessionsSessionCallbacks;
}

/**
 * One `browser.sessions` stream as this renderer sees it.
 *
 * Two implementations, and which one you get is decided by whether this shell
 * has a desktop bridge, and whether main takes the stream (see
 * {@link openRemoteSession}):
 *
 *  - DESKTOP: main owns the socket and every cookie-bearing frame on it, and
 *    this renderer holds an IPC-backed view of the UX projection (H10).
 *  - EVERY OTHER SHELL (mobile, dev/browser): there is no main process and no
 *    jar on this machine, so the renderer opens the stream itself. It cannot
 *    receive a jar frame: the host only sends those to a subscriber that sent
 *    `electronTabLifecycleReady` and answered a desktop identity challenge,
 *    which needs a keystore this shell does not have. The projection below
 *    drops any it somehow saw rather than relying on that argument.
 */
export function openBrowserSessionsSession(
  args: BrowserSessionsSessionArgs,
): BrowserSessionsSession {
  const browserView = args.browserView;
  if (browserView === null) return withoutMain(openDirectSession(args));
  if (args.userId === null) {
    // UX only: main reads the signed-in user itself and would simply answer
    // nothing, so asking before this renderer knows who it is would spend an
    // IPC and show `connecting` either way. The coordinator restarts when the
    // identity arrives.
    return withoutMain({ send: () => undefined, close: () => undefined });
  }
  return args.isOwnHost
    ? withoutMain(openIpcSession(browserView, args))
    : openRemoteSession(browserView, args);
}

function withoutMain(stream: BrowserSessionsStream): BrowserSessionsSession {
  return { ...stream, askMainAgain: () => undefined };
}

/**
 * Another machine's stream: main's, or this renderer's own while main turns it
 * away, because the window holds its allowance or main does not know a
 * just-created machine yet. An own stream carries no login and draws no native
 * tab, so the tile keeps its picture. Main is asked again whenever a place may
 * have freed and each time the own stream connects, and takes over only once
 * its stream is live.
 */
function openRemoteSession(
  browserView: BrowserViewBridge,
  args: BrowserSessionsSessionArgs,
): BrowserSessionsSession {
  let main: BrowserSessionsStream | null = null;
  let own: BrowserSessionsStream | null = null;
  let closed = false;

  const openMain = (): void => {
    const end = (): void => {
      main?.close();
      main = null;
    };
    const onStatus = (status: BrowserSessionsStatus): void => {
      if (own === null) {
        if (
          status.lifecycle !== "failed" ||
          !isBrowserSessionsRefusedByMain(status.errorMessage)
        ) {
          args.callbacks.onStatus(status);
          return;
        }
        end();
        openOwn();
        // Main admits a stream before it looks its machine up, so this refusal
        // gives a place back. Only here: a refusal of the ask made again frees
        // one too, and answering that would ask again without end.
        if (status.errorMessage === BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE) {
          args.callbacks.onPlaceFreed();
        }
        return;
      }
      if (
        status.lifecycle === "failed" ||
        status.lifecycle === "closed" ||
        status.lifecycle === "unsupported"
      ) {
        end();
        return;
      }
      if (status.lifecycle !== "live") return;
      own.close();
      own = null;
      // What was asked on the own stream ends with it.
      args.callbacks.onStatus({
        ...status,
        lifecycle: "connecting",
        continuity: null,
      });
      args.callbacks.onStatus(status);
    };
    main = openIpcSession(browserView, {
      ...args,
      callbacks: { ...args.callbacks, onStatus },
    });
  };

  const askMainAgain = (): void => {
    if (!closed && own !== null && main === null) openMain();
  };

  const openOwn = (): void => {
    if (closed) return;
    own = openDirectSession({
      ...args,
      callbacks: {
        ...args.callbacks,
        onStatus: (status) => {
          args.callbacks.onStatus(status);
          if (status.lifecycle === "live") askMainAgain();
        },
      },
    });
  };

  openMain();
  return {
    send: (frame) => {
      (own ?? main)?.send(frame);
    },
    close: () => {
      closed = true;
      own?.close();
      main?.close();
    },
    askMainAgain,
  };
}

function openIpcSession(
  browserView: BrowserViewBridge,
  args: BrowserSessionsSessionArgs,
): BrowserSessionsStream {
  const key = args.key;
  let closed = false;
  const subscription = browserView.onSessionsStreamEvent((envelope) => {
    if (closed || !sameStreamKey(envelope.key, key)) return;
    const event = envelope.event;
    switch (event.kind) {
      case "status":
        args.callbacks.onStatus(event);
        return;
      case "frame":
        args.callbacks.onFrame(event.frame);
        return;
      case "tabBound":
        args.callbacks.onTabBound(event.capability);
        return;
      case "tabReleased":
        args.callbacks.onTabReleased(event.capability);
        return;
      default: {
        // A new envelope kind is a COMPILE error here, not a tab release. The
        // old `default` read `event.capability` off whatever arrived, so an
        // added kind was delivered as a release and failed only if it happened
        // to lack that field. Same discipline the coordinator's frame router
        // states for the server-frame union.
        const unreachable: never = event;
        void unreachable;
      }
    }
  });
  void browserView.openSessionsStream(key).catch((cause: unknown) => {
    appLogger.warn("[browser] could not open the sessions stream", {
      cause: loggableIpcError(cause),
    });
    // Gated on `closed` the way the event handler above is: the open is an IPC
    // round trip, so its rejection can land after the coordinator closed this
    // session - and the coordinator reuses one `onStatus` closure across
    // incarnations, so a late `failed` from a dead session would be reported
    // against the live one that replaced it.
    if (closed) return;
    args.callbacks.onStatus({
      lifecycle: "failed",
      errorMessage: "Browser sessions stream failed.",
      continuity: null,
      remoteDesktopPlacementPending: false,
      supportsReopenTabHere: false,
    });
  });
  return {
    send: (frame) => {
      if (closed) return;
      void browserView.sendSessionsFrame({ key, frame }).catch(ignoreSendError);
    },
    close: () => {
      if (closed) return;
      closed = true;
      subscription.dispose();
      void browserView.closeSessionsStream(key).catch(ignoreSendError);
    },
  };
}

function openDirectSession(
  args: BrowserSessionsSessionArgs,
): BrowserSessionsStream {
  const transport = args.openTransport(args.key.hostId);
  let stream: BrowserSessionsStreamClient | null = null;
  try {
    stream = new BrowserSessionsStreamClient({
      wsStreamClient: transport.wsStreamClient,
      registerLoginRemoval: transport.registerLoginRemoval,
      scope: args.key.scope,
      callbacks: {
        onServerFrame: (frame) => {
          const ux = asUxServerFrame(frame);
          if (ux === null) return;
          args.callbacks.onFrame(ux);
        },
        onConnectionStatus: (status, reason, _retryCause, continuity) => {
          args.callbacks.onStatus({
            lifecycle: browserSessionsLifecycle(status, reason),
            errorMessage: browserSessionsError(status, reason),
            continuity,
            remoteDesktopPlacementPending: false,
            // `null` only inside the constructor, before any handshake.
            supportsReopenTabHere: stream?.supportsReopenTabHere() ?? false,
            supportsNativeBrowserShape:
              stream?.supportsNativeBrowserShape() ?? false,
            supportsSharedAgentInput:
              stream?.supportsSharedAgentInput() ?? false,
          });
        },
      },
    });
  } catch (cause) {
    transport.close();
    throw cause;
  }
  const opened = stream;
  // The same post-close contract the IPC path has: a `send` after close is
  // ignored rather than pushed into a closed client, and a second `close` is a
  // no-op rather than a second close of the client and the transport. Both
  // implementations satisfy one interface, so they answer the same way.
  let closed = false;
  return {
    send: (frame) => {
      if (closed) return;
      opened.sendClientFrame(frame);
    },
    close: () => {
      if (closed) return;
      closed = true;
      opened.close();
      transport.close();
    },
  };
}

/**
 * The one narrowing on the direct path. A jar frame here would mean a host
 * treated a shell with no keystore as jar-authorized; it is dropped rather
 * than handled, because this shell has no jar to put it in.
 */
function asUxServerFrame(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsUxServerFrame | null {
  // Membership in the protocol's own exclusion set, not a second copy of it:
  // the predicate narrows to exactly what `BrowserSessionsUxServerFrame`
  // excludes, so a new jar frame is dropped here the moment it is listed there.
  if (isBrowserSessionsJarServerFrame(frame)) {
    appLogger.warn("[browser] dropped a jar frame on a shell with no jar", {
      frameKind: frame.kind,
    });
    return null;
  }
  return frame;
}

function sameStreamKey(
  left: BrowserSessionsStreamKey,
  right: BrowserSessionsStreamKey,
): boolean {
  return (
    sameScope(left.scope, right.scope) &&
    left.hostId === right.hostId &&
    left.identityKey === right.identityKey
  );
}

function sameScope(left: HostResourceScope, right: HostResourceScope): boolean {
  if (left.kind === "independent") return right.kind === "independent";
  return right.kind === "epic" && right.epicId === left.epicId;
}

function ignoreSendError(cause: unknown): void {
  appLogger.warn("[browser] a browser sessions request did not reach main", {
    cause: loggableIpcError(cause),
  });
}
