import type {
  BrowserViewCertificateErrorChange,
  BrowserViewNativeTabKey,
  BrowserViewStatus,
  BrowserViewTileKey,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserAnnotationSession } from "../annotation/browser-annotation-session";
import type { BrowserSessionProfile } from "../browser-session";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
} from "../debug/browser-debug-session";
import type { BrowserViewEntryKey } from "./browser-view-entry-registry";
import type {
  BrowserViewDevToolsWindow,
  BrowserViewWebContents,
} from "../browser-view-port";
import type { NativeBrowserViewLifecycle } from "./native-browser-view-lifecycle";
import type { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";

/**
 * The single renderer-notification seam every subsystem writes through
 * (`RunnerIpcBridge.safeSendToWindow`); the boolean reports delivery.
 */
export type BrowserViewSend = (
  windowId: string,
  channel: (typeof RunnerHostEvent)[keyof typeof RunnerHostEvent],
  payload: unknown,
) => boolean;

/**
 * Every `webContents.on(...)` registration for one guest, keyed by event name.
 * Attach and teardown both iterate this map, so the two cannot drift. The
 * handler type is the emitter's own so both loops type-check against it.
 */
export type BrowserViewListenerMap = Readonly<
  Record<string, Parameters<NodeJS.EventEmitter["on"]>[1]>
>;

export interface BrowserViewEntry {
  surface: BrowserViewEntryKey | null;
  surfaceBindingId: string | null;
  readonly guestKey: string;
  readonly identity: BrowserViewNativeIdentity;
  /**
   * The jar this guest was born into, kept on the entry because teardown is
   * the only thing that can tell an isolated session's partition it may go:
   * by then the host frame that named the profile is long gone.
   */
  readonly profile: BrowserSessionProfile;
  /** Resolved Electron session partition for this guest (`releaseIsolatedSessionStorage`). */
  readonly partition: string;
  /** The guest itself. Capability code talks only to this. */
  readonly webContents: BrowserViewWebContents;
  readonly listeners: BrowserViewListenerMap;
  desiredVisible: boolean;
  requestedUrl: string;
  currentUrl: string;
  currentTitle: string;
  status: BrowserViewStatus;
  statusReason: string | null;
  /**
   * Identity of the host-initiated navigation the current `loading` belongs
   * to. Bumped by navigate / reload / back / forward, reported on every status
   * change so the renderer can tell a new episode from a refresh of one.
   */
  navigationAttempt: number;
  findState: BrowserViewEntryFindState;
  certificateError: BrowserViewCertificateErrorChange | null;
  debugSession: BrowserDebugSession | null;
  /**
   * A localStorage script holds a debugger lease through cleanup in
   * `navigateAccepted`. Installation failure releases it too. Closing an
   * unaccepted tab disposes the session and its leases.
   */
  seedLease: BrowserDebugLease | null;
  /**
   * Taken by the first agent CDP dispatch and held for the rest of this tab
   * incarnation. Nothing on the wire says when an agent is done with a tab, and
   * the frame routes a command sequence resolves must stay valid across it.
   */
  agentCdpLease: BrowserDebugLease | null;
  annotationSession: BrowserAnnotationSession | null;
  devToolsWindow: BrowserViewDevToolsWindow | null;
  /**
   * Set when the host window's own renderer starts a fresh main-frame
   * navigation or crashes, before the new renderer has re-upserted this
   * entry. Cleared when the surface is rebound.
   */
  rendererResetPending: boolean;
  internalNavigation: boolean;
  /** Changes even when child navigation leaves the top document and bounds intact. */
  pictureChildRevision?: symbol;
  /**
   * A cross-window replacement can close the last guest before its successor
   * exists. Defer releasing the isolated partition so storage survives the
   * move. Resume release if replacement fails.
   */
  succeededByReplacement: boolean;
  /** One teardown shared by every close trigger for this guest. */
  closePromise: Promise<void> | null;
}

/**
 * Use the tile's requested visibility for electronTabState.viewed and
 * preview eligibility. The native file picker and dangerous download
 * prompts also need the tile's window to be shown.
 */
export function isEntryViewed(entry: BrowserViewEntry): boolean {
  return entry.surface !== null && entry.desiredVisible;
}

export interface BrowserViewNativeIdentity {
  readonly key: BrowserViewNativeTabKey;
  /**
   * Fixed for this incarnation. `replaceNativeGuestForWindow` mints a new id
   * so `findExactNativeEntry` and `releaseTab` reject stale calls.
   */
  readonly registrationId: string;
  /** Current renderer connection that owns this guest's lifecycle stream. */
  lifecycleWindowId: string;
  /**
   * The stream connection that last ensured this guest, by birth or restore.
   * A release that names no registration never closes a guest that
   * connection still holds.
   */
  ensuredOnConnectionId: string | null;
  readonly lifecycle: NativeBrowserViewLifecycle;
}

export interface BrowserViewEntryFindState {
  readonly appRequestId: number;
  readonly query: string;
  readonly matchCase: boolean;
  readonly sessionsByElectronRequestId: Map<
    number,
    BrowserViewEntryFindSession
  >;
}

export interface BrowserViewEntryFindSession {
  readonly appRequestId: number;
  readonly query: string;
  readonly matchCase: boolean;
}

export function requireSurface(entry: BrowserViewEntry): BrowserViewEntryKey {
  if (entry.surface === null) {
    throw new Error(`Browser guest ${entry.guestKey} has no surface.`);
  }
  return entry.surface;
}

export function toTileKey(key: BrowserViewEntryKey): BrowserViewTileKey {
  return {
    viewTabId: key.viewTabId,
    paneId: key.paneId,
    tileInstanceId: key.tileInstanceId,
    pageSessionId: key.pageSessionId,
  };
}
