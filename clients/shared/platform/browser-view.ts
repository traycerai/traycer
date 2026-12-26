import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "../host-transport/i-stream-session";
import { isMethodIncompatibleClose } from "../host-transport/i-stream-session";
import type {
  BrowserScreencastServerFrame,
  BrowserSessionsUxClientFrame,
  BrowserSessionsUxServerFrame,
  BrowserViewportGeometry,
  BrowserViewportIntent,
} from "@traycer/protocol/host/browser/contracts";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type {
  BrowserAnnotationAttachResultInput,
  BrowserAnnotationAttachedIpcEvent,
  BrowserAnnotationSessionIpcEvent,
  BrowserAnnotationSetTargetChatLabelInput,
  BrowserAnnotationStartInput,
  BrowserAnnotationStartResult,
  BrowserViewTileKey,
} from "./browser-annotation";

export type { BrowserViewTileKey };

/** Stable identity of an Electron-owned browser guest. Presentation is separate. */
export interface BrowserViewNativeTabKey {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
}

/** Exact authority for one live Electron-owned browser guest incarnation. */
export interface BrowserViewNativeTabCapability extends BrowserViewNativeTabKey {
  readonly registrationId: string;
}

/**
 * Main asks the trusted renderer to create a blank `<webview>` for this grant.
 * The grant and its partition only - no tab identity, never seed or cookie
 * material.
 */
export interface BrowserViewGuestMountRequested {
  readonly registrationId: string;
  readonly partition: string;
}

/** Main tells the renderer to drop the DOM guest for this grant or registration. */
export interface BrowserViewGuestReleaseRequested {
  readonly registrationId: string;
}

/**
 * Main is about to read this guest's pixels (a screenshot, a PiP frame). An
 * unshown guest is parked where the compositor does not draw it, so it costs
 * nothing; a read needs a drawn frame, so main holds it drawn for the read.
 */
export interface BrowserViewGuestDrawHoldRequested {
  readonly holdId: string;
  readonly registrationId: string;
}

/** The read is over; the guest may stop drawing if no tile shows it. */
export interface BrowserViewGuestDrawHoldReleased {
  readonly holdId: string;
  readonly registrationId: string;
}

/**
 * Main asks the app page to re-hide a guest after a read that turned its
 * throttling off while its window was hidden or minimised: Chromium swallowed
 * the guest's hide then, and the page re-hides it by making its frame not
 * rendered for one style pass.
 */
export interface BrowserViewGuestFrameRehideRequested {
  readonly requestId: string;
  readonly registrationId: string;
}

/**
 * `rehidden: false` when the page did not re-hide it because its window is on
 * screen again, so main resets the guest the way an on-screen window needs.
 */
export interface BrowserViewGuestFrameRehideResult {
  readonly requestId: string;
  readonly registrationId: string;
  readonly rehidden: boolean;
}

/** A page's `prompt()` for its tile to show while it is open. */
export interface BrowserViewPagePrompt {
  readonly promptId: string;
  readonly message: string;
  readonly defaultValue: string;
}

export type BrowserViewPagePromptChange =
  | (BrowserViewPagePrompt & {
      readonly kind: "opened";
      readonly registrationId: string;
    })
  | {
      readonly kind: "closed";
      readonly registrationId: string;
      readonly promptId: string;
    };

export interface BrowserViewPagePromptAnswer {
  readonly promptId: string;
  readonly accepted: boolean;
  readonly text: string;
}

/** One passkey a page can sign in with; either name may be missing. */
export interface BrowserViewPasskeyAccount {
  readonly credentialId: string;
  readonly name: string | null;
  readonly displayName: string | null;
}

/** A page's passkey sign-in for its tile to show while the person chooses. */
export interface BrowserViewPasskeyPicker {
  readonly pickerId: string;
  readonly relyingPartyId: string;
  readonly accounts: readonly BrowserViewPasskeyAccount[];
}

export type BrowserViewPasskeyPickerChange =
  | (BrowserViewPasskeyPicker & {
      readonly kind: "opened";
      readonly registrationId: string;
    })
  | {
      readonly kind: "closed";
      readonly registrationId: string;
      readonly pickerId: string;
    };

/** `null` cancels. */
export interface BrowserViewPasskeyPickerAnswer {
  readonly pickerId: string;
  readonly credentialId: string | null;
}

/**
 * Whether the renderer takes the guest's keys and scrolls while a remote
 * dialog or the desktop prompt card that took it over blocks the page.
 */
export interface BrowserViewGuestInputHeld {
  readonly registrationId: string;
  readonly held: boolean;
}

/** A key the renderer took for a guest, in the fields Electron's `Input` has. */
export interface BrowserViewGuestHeldKey {
  readonly key: string;
  readonly code: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly isAutoRepeat: boolean;
}

/** What a browser tile's zoom key does with a modifier held; null for another key. */
export function browserZoomStepForKey(key: string): 1 | -1 | 0 | null {
  if (key === "+" || key === "=") return 1;
  if (key === "-" || key === "_") return -1;
  if (key === "0" || key === ")") return 0;
  return null;
}

/** Names a guest's registration on the element that holds its `<webview>`. */
export const BROWSER_GUEST_REGISTRATION_ATTRIBUTE =
  "data-browser-guest-registration";

/**
 * The person's input at a guest whose input is held, or whether the app page
 * holds keyboard focus for that guest (`focused`, `blurred`).
 */
export type BrowserViewGuestHeldInputReport =
  | {
      readonly kind: "pointer" | "wheel" | "focused" | "blurred";
      readonly registrationId: string;
    }
  | {
      readonly kind: "key";
      readonly registrationId: string;
      readonly input: BrowserViewGuestHeldKey;
    };

/** The renderer has drawn the held guest, or does not know it (`applied: false`). */
export interface BrowserViewGuestDrawHoldApplied {
  readonly holdId: string;
  readonly registrationId: string;
  readonly applied: boolean;
}

/**
 * Main's word to the app page about an agent's input to one of its guests.
 * Chromium moves window focus to any guest that gets a mouse press, an
 * agent's included, and tells the app page so over the same frame channel
 * these travel on. That order is what makes them usable:
 *
 * - `begin` / `end` bracket one agent input command. Any focus move the
 *   command causes reaches the page inside its bracket, so the page can put
 *   the person's element back and keep the move from app code. `end` follows
 *   once that move has been handed back, not the agent page's answer.
 * - `personPress` arrives before the person's press moves focus into that
 *   guest, so the page leaves that move alone.
 * - `reclaim` asks the page to take focus back into its own frame now, and
 *   answer `reclaimed`. Chromium moves the window's focus back for a frame the
 *   page reports focused, even while the guest holding it has no focused frame
 *   of its own, when it moves none for a press. It holds back the focus
 *   events it causes as a bracket does, until an `end` with its `reclaimId`
 *   follows, once focus has gone on from the page.
 *
 * `agentRegistrationIds` names every guest an agent drives in this window.
 */
export type BrowserViewAgentFocusSignal =
  | {
      readonly kind: "begin";
      readonly bracketId: string;
      readonly registrationId: string;
      readonly agentRegistrationIds: readonly string[];
    }
  | {
      readonly kind: "end";
      readonly bracketId: string;
    }
  | {
      readonly kind: "personPress";
      readonly registrationId: string;
    }
  | {
      readonly kind: "reclaim";
      readonly reclaimId: string;
    };

/**
 * What the page tells main. `guardStarted` / `guardStopped`: whether this page
 * runs the guard; main waits for brackets to open only in one that does. A
 * `begin` is answered at once: `bracketOpened`, or `bracketHeld` while an
 * input-method composition is open, then `bracketOpened` once it has ended.
 * Main sends no input while a bracket is held, however long that is.
 * `tileTookFocus`: inside a bracket, focus left this page for that tile, which
 * is how main learns of a press Chromium delivered after its dispatch.
 * `reclaimStarting`: sent just before the page moves focus for that
 * `reclaim`, on the channel the move uses. Focus on the page before it is the
 * person's or app code's, and after it the take-back's.
 * `reclaimed`: sent once the page has taken focus back for that `reclaim`.
 * Its `appFocused`: the person or app code put focus on an element of the
 * page since it last lost the window's focus, or in a tile where it still is,
 * so the page took nothing back: that focus is theirs. The `appFocused` report says the same of a move made
 * inside a bracket. Its `reclaimId`: the take-back the page last took focus
 * back for, when this move came after it with no loss of focus between; null
 * otherwise. Focus a take-back left on the page is main's until it moves on,
 * so only a move made after it overrides it.
 * `appFocusesTile`: app code is about to focus that tile's page, a menu or
 * dialog putting focus back included. Sent ahead of the move, on its channel:
 * the move is the person's, as their press there is. The page has classified
 * it itself, so no `personPress` follows.
 */
export type BrowserViewAgentFocusReport =
  | { readonly kind: "guardStarted" }
  | { readonly kind: "guardStopped" }
  | { readonly kind: "bracketHeld"; readonly bracketId: string }
  | {
      readonly kind: "bracketOpened";
      readonly bracketId: string;
      readonly guestScale?: number;
    }
  | { readonly kind: "tileTookFocus"; readonly registrationId: string }
  | { readonly kind: "reclaimStarting"; readonly reclaimId: string }
  | {
      readonly kind: "reclaimed";
      readonly reclaimId: string;
      readonly appFocused: boolean;
    }
  | { readonly kind: "appFocused"; readonly reclaimId: string | null }
  | { readonly kind: "appFocusesTile"; readonly registrationId: string };

/** Logical guest sizing only; placement remains the renderer's CSS anchor. */
export interface BrowserViewGuestViewportRequested {
  readonly requestId: string;
  readonly registrationId: string;
  readonly revision: number;
  readonly width: number;
  readonly height: number;
  readonly intent: BrowserViewportIntent;
  readonly zoom: number;
  readonly remoteHolder: boolean;
  /** A phone holds Fit, including when the display already has its density. */
  readonly phoneFit?: boolean;
  /** The current capture could not verify the full-size drawing. */
  readonly fitBlocked?: boolean;
  /** Guest box pixels per page pixel after accounting for window zoom. */
  readonly densityScale?: number;
}

export type BrowserViewGuestViewportEvent =
  | BrowserViewGuestViewportRequested
  | {
      readonly registrationId: string;
      readonly requestId: string;
      readonly fitBlocked: boolean;
      readonly revision: number;
    }
  | {
      readonly registrationId: string;
      readonly requestId: string;
      readonly holdScale: boolean;
    };

export interface BrowserViewGuestViewportResult {
  readonly requestId: string;
  readonly registrationId: string;
  readonly revision: number;
  readonly applied: boolean;
  /** How much the tile scales the page down to fit it; 1 at full size. */
  readonly squeeze: number;
  /** A phone Fit drawn at page size with the excess outside the pane. */
  readonly clipped?: boolean;
  /** Wait for cancellation before leaving the currently drawn scale. */
  readonly beforeFitShrink?: boolean;
  /** Where the shown page is drawn, in the window's own CSS pixels. */
  readonly corner: { readonly x: number; readonly y: number } | null;
}

export interface BrowserViewElectronViewport extends BrowserViewNativeTabCapability {
  /** Existing sessions stream incarnation; never sent through renderer IPC. */
  readonly connectionId: string;
  readonly revision: number;
  readonly intent: BrowserViewportIntent;
  readonly geometry: BrowserViewportGeometry;
  readonly touch: boolean;
  readonly remoteHolder: boolean;
  readonly phoneDensity?: boolean;
}

export interface BrowserViewAttachSurface extends BrowserViewNativeTabCapability {
  readonly bindingId: string;
  readonly surface: BrowserViewTileKey;
}

export interface BrowserViewDetachSurface extends BrowserViewNativeTabCapability {
  readonly bindingId: string;
}

export interface PipCaptureStartInput extends BrowserViewNativeTabCapability {
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
}

export type BrowserViewElectronTabControlAction =
  | { readonly kind: "navigate"; readonly url: string }
  | { readonly kind: "reload" }
  /**
   * Cancel the in-flight host-driven navigation, as a browser's Stop button
   * does: the page beneath stays as it is and the tile settles to `ready`
   * on it. A no-op on a tab that is not loading.
   */
  | { readonly kind: "stop" }
  | { readonly kind: "goBack" }
  | { readonly kind: "goForward" }
  | { readonly kind: "zoomIn" }
  | { readonly kind: "zoomOut" }
  | { readonly kind: "resetZoom" }
  | { readonly kind: "openDevTools" };

/**
 * Who asked for a control. `tileChrome` is the tile's own address bar and
 * navigation buttons, which the person pressed: a navigation it starts is the
 * person's own. Every other caller is `app`.
 */
export type BrowserViewElectronTabControlOrigin = "tileChrome" | "app";

export type BrowserViewElectronTabControl = BrowserViewNativeTabCapability & {
  readonly action: BrowserViewElectronTabControlAction;
  readonly origin: BrowserViewElectronTabControlOrigin;
};

export const BROWSER_VIEW_VIEWPORT_PRESET_IDS = [
  "responsive",
  "mobile",
  "tablet",
  "desktop",
] as const;

export type BrowserViewViewportPresetId =
  (typeof BROWSER_VIEW_VIEWPORT_PRESET_IDS)[number];

export type BrowserViewStatus = "loading" | "ready" | "dead";

/**
 * The `dead` reason main reports for a tab whose load stopped at a
 * certificate error. The tile shows that error's card only while the tab's
 * status still says this.
 */
export const BROWSER_VIEW_CERTIFICATE_ERROR_REASON = "Certificate error";

export interface BrowserViewNativeTabStatusChange extends BrowserViewNativeTabCapability {
  readonly url: string;
  readonly title: string | null;
  readonly status: BrowserViewStatus;
  readonly reason: string | null;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly zoomPercent: number;
  /**
   * Which host-initiated navigation this reading belongs to. Monotonic per
   * guest incarnation; bumped by every navigate / reload / back / forward the
   * manager drives. A `loading` that carries the same attempt as the last one
   * is a refresh of the same episode (a title or zoom report), not progress -
   * the renderer's stall clock keys on this rather than on report volume.
   */
  readonly navigationAttempt: number;
  /**
   * Whether a tile is showing this guest right now.
   *
   * Read by main, which reports it to the host as `electronTabState.viewed`.
   * It used to be the renderer's answer, because the renderer held the surface
   * lease AND the stream; with the stream in main (H10) the attachment is
   * read where it actually lives - the manager's own entry - rather than
   * inferred from a lease object on the far side of an IPC boundary.
   */
  readonly viewed: boolean;
  /**
   * True only on the report of a main-frame, cross-document commit whose
   * navigation started within a second of the person's own local activation
   * input on this guest. Reported to the host as
   * `electronTabState.userActivated`.
   */
  readonly userActivated: boolean;
}

export interface BrowserViewFindRequest extends BrowserViewTileKey {
  readonly requestId: number;
  readonly query: string;
  readonly matchCase: boolean;
  readonly forward: boolean;
  readonly findNext: boolean;
}

export interface BrowserViewFindStop extends BrowserViewTileKey {
  readonly requestId: number;
}

type BrowserViewFindStatus = "idle" | "searching" | "ready" | "error";

export interface BrowserViewFindChange extends BrowserViewTileKey {
  readonly requestId: number;
  readonly query: string;
  readonly matchCase: boolean;
  readonly status: BrowserViewFindStatus;
  readonly current: number;
  readonly total: number;
  readonly errorMessage: string | null;
}

export type BrowserViewDownloadState =
  | "prompting"
  | "progressing"
  | "completed"
  | "cancelled"
  | "interrupted";

export interface BrowserViewDownloadChange extends BrowserViewTileKey {
  readonly downloadId: string;
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly totalBytes: number;
  readonly receivedBytes: number;
  readonly state: BrowserViewDownloadState;
  readonly dangerType: string | null;
  readonly canCancel: boolean;
}

export interface BrowserViewDownloadCancel {
  readonly downloadId: string;
}

export interface BrowserViewCertificateErrorChange extends BrowserViewTileKey {
  readonly certificateErrorId: string;
  readonly url: string;
  readonly hostname: string;
  readonly error: string;
  readonly fingerprint: string;
  readonly subject: string;
  readonly issuer: string;
}

export interface BrowserViewCertificateTrust extends BrowserViewTileKey {
  readonly certificateErrorId: string;
}

export interface BrowserViewOpenTileRequest extends BrowserViewTileKey {
  readonly url: string;
  /** Chromium's disposition for the in-page open: `background-tab` is the
   * only one that maps to `background` (middle/ctrl/cmd-click). */
  readonly disposition: "foreground" | "background";
  /**
   * Whether a real user gesture had landed on the OPENER page recently when
   * it called `window.open`. Electron reports a featureless scripted
   * `window.open` identically to a `_blank` link click, so the page itself
   * cannot be asked: main is the only side that holds this, and a reader that
   * assumes a person clicked lets a page's own script commit a focus with the
   * authority of a human gesture.
   *
   * `undefined` from a main process older than this field. Absence is not
   * evidence of a gesture, so a reader must treat it exactly as `false` -
   * test for `=== true` rather than falling back to a default.
   *
   * The tile consumes its local activation once. A native sign-in popup
   * uses an independent gesture budget.
   */
  readonly openerHadUserGesture: boolean | undefined;
}

/**
 * What a reserved chord does to the tile that owns keyboard focus, when the
 * chord is BROWSER-scoped rather than app-scoped. Main claims the keystroke
 * from the guest page and names one of these back to the renderer, which runs
 * it against the focused tile's own session tab.
 */
export type BrowserViewTileCommand = "closeTab" | "newTab" | "focusAddressBar";

/**
 * One row of the guest-focused input policy: which chord, and what it means
 * while a native browser tile has focus. `command: null` is the app-forwarded
 * case - main replays the keystroke into the host renderer so the app's own
 * keybinding runs, exactly as if the guest never had focus.
 */
export interface BrowserViewReservedChord {
  readonly token: string;
  readonly command: BrowserViewTileCommand | null;
}

export interface BrowserViewTileCommandEvent extends BrowserViewTileKey {
  readonly command: BrowserViewTileCommand;
}

export interface BrowserViewSnapshotInvalidatedChange extends BrowserViewTileKey {
  readonly reason: string;
}

/**
 * Which browser a login-import source was read from. `file` is a cookie
 * export the user picked (Netscape `cookies.txt`, Cookie-Editor JSON, or a
 * Playwright storage state).
 */
export type LoginImportBrowser =
  | "chrome"
  | "chromium"
  | "edge"
  | "brave"
  | "arc"
  | "vivaldi"
  | "opera"
  | "aside"
  | "helium"
  | "firefox"
  | "safari"
  | "file";

/** The product names the dialog and main's confirmation both show. */
export const LOGIN_IMPORT_BROWSER_LABELS: Readonly<
  Record<LoginImportBrowser, string>
> = {
  chrome: "Google Chrome",
  chromium: "Chromium",
  edge: "Microsoft Edge",
  brave: "Brave",
  arc: "Arc",
  vivaldi: "Vivaldi",
  opera: "Opera",
  aside: "Aside",
  helium: "Helium",
  firefox: "Firefox",
  safari: "Safari",
  file: "Cookie file",
};

/**
 * One importable cookie jar on this machine. `id` is opaque and derived from
 * the source's location: the renderer never learns a filesystem path, and can
 * only name a source the desktop listed for it. It survives a re-listing, so a
 * scan taken in one settings window is still valid after another lists the
 * sources, and it changes the moment the underlying jar moves - which is
 * exactly when an earlier scan must not be trusted.
 */
export interface LoginImportSource {
  readonly id: string;
  readonly browser: LoginImportBrowser;
  /** "Default", "Work", a Firefox profile name, or the picked file's name. */
  readonly profileLabel: string;
  /** When the jar was last written, or null when the desktop cannot tell. */
  readonly lastUsedAt: number | null;
}

/**
 * Why a source cannot be read at all. Every value is a state the dialog can
 * explain and the user can act on; none carries a message from the OS.
 */
export type LoginImportBlocked =
  | "keyring-unavailable"
  | "needs-full-disk-access"
  | "browser-locked"
  /**
   * Import only: the source changed between the scan and the Import click in
   * a way that would open a keystore the Choose step did not name (a site the
   * scan read as plaintext gained an encrypted row). Nothing was imported and
   * no prompt fired; the way back in is a fresh scan.
   */
  | "source-changed"
  /**
   * Import only: more sites were chosen than the desktop's forget ledger
   * keeps at once (a thousand or so), which is what tells every host to
   * replace them. Nothing was imported and no prompt fired; choose fewer
   * sites and import in batches.
   */
  | "too-many-sites"
  /**
   * The source is a regular file bigger than the desktop will read into
   * main in one go (tens of megabytes; a cookie export is kilobytes). A path
   * that is not a regular file at all - a FIFO, a device - is `unreadable`.
   */
  | "file-too-large"
  /**
   * An installed profile's cookie database (with its write-ahead log) is
   * bigger than the desktop will copy, or holds more rows than it will read
   * - many times what any browser keeps, so a corrupt or runaway file rather
   * than a big jar. Nothing is copied or read.
   */
  | "profile-too-large"
  | "unreadable";

/**
 * The OS credential store the Import click will touch for this source. Known
 * from the scan without touching it: the cookie rows' encryption prefix says
 * which key they need. `null` when nothing in the selection is encrypted.
 */
export type LoginImportUnlock =
  | "macos-keychain"
  | "linux-keyring"
  | "windows-dpapi";

export interface LoginImportSite {
  /** Registrable domain (eTLD+1); never a cookie name, never a value. */
  readonly domain: string;
  readonly cookieCount: number;
  /**
   * The keystore importing THIS site opens, or `null` for a site whose rows
   * are all plaintext. The dialog's pre-prompt explainer is derived from the
   * selected sites' values, so a plaintext-only selection promises no prompt.
   */
  readonly unlock: LoginImportUnlock | null;
}

export interface LoginImportExcludedSite {
  readonly domain: string;
  readonly cookieCount: number;
  readonly unlock: LoginImportUnlock | null;
  readonly reason: "google-device-bound";
}

/**
 * What a source holds, read from metadata only: no keystore is opened and no
 * value is decrypted, so a scan never prompts. Counts are honest by
 * construction - a cookie the import cannot bring over is reported under the
 * reason it cannot, never dropped from the arithmetic.
 */
export interface LoginImportScan {
  readonly sourceId: string;
  /**
   * This scan's own opaque token, which the import request must quote. Two
   * Settings windows can scan the same source, and each import is checked
   * against the scan ITS window rendered - the site list and the keystore
   * promise the user saw - never against whichever scan came last.
   */
  readonly scanId: string;
  readonly sites: readonly LoginImportSite[];
  readonly excluded: readonly LoginImportExcludedSite[];
  /** Windows App-Bound-Encryption rows (`v20`), which no app can decrypt. */
  readonly protectedCookieCount: number;
  /**
   * CHIPS / container cookies, which have no unpartitioned home in the jar.
   */
  readonly partitionedCookieCount: number;
  /**
   * Records the reader could not make a row of (a Safari record that fails
   * its bounds check). They belong to no site, so they are neither listed
   * nor counted under `skippedInvalid`; the dialog names them so the scan
   * does not claim to account for everything.
   */
  readonly unreadableCookieCount: number;
  readonly unlock: LoginImportUnlock | null;
  readonly blocked: LoginImportBlocked | null;
}

export interface LoginImportRequest {
  readonly sourceId: string;
  /**
   * The `scanId` of the scan this request's domains were chosen from. An
   * import honours only that scan's site list; a token the desktop no longer
   * holds (a failed re-scan, a retired source, a scan that fell out of the
   * retained set) answers `unreadable`, and the dialog's Try again re-scans.
   */
  readonly scanId: string;
  /**
   * Registrable domains from the scan's `sites` - and, only with
   * `includeDeviceBound`, from its `excluded`; anything else is ignored.
   */
  readonly domains: readonly string[];
  /**
   * The user's explicit opt-in to the scan's `excluded` (Google) sites.
   * Google binds its sessions to the device, so an imported one can end on
   * its own; the dialog says so beside the toggle, and the desktop honours a
   * Google domain only when this is true.
   */
  readonly includeDeviceBound: boolean;
}

export type LoginImportResult =
  | {
      readonly status: "imported";
      readonly importedSites: number;
      readonly importedCookies: number;
      /**
       * Chosen sites the jar already held cookies for, now replaced: the
       * cookies the source did not carry are gone, and so is the site's
       * localStorage, which belonged to whichever account was signed in
       * before.
       */
      readonly replacedSites: number;
      /**
       * Cookies the scan COUNTED for a chosen site that could not be written:
       * a value that would not decrypt, or a `set` Electron refused. A row the
       * scan never counted - expired, nameless, breaking its own prefix rule -
       * is not here either, so a site's `cookieCount` from the scan is exactly
       * its share of `importedCookies` plus its share of this number.
       */
      readonly skippedInvalid: number;
      /**
       * Hosts that acked the jar main pushed after the write, counted once per
       * host. Zero is an ordinary outcome (no host has a live stream yet), not
       * a failure: the import is on this machine either way, and the next
       * capture carries it.
       */
      readonly notifiedHosts: number;
    }
  | {
      readonly status: "blocked";
      readonly reason:
        | LoginImportBlocked
        | "keychain-denied"
        | "saved-logins-off"
        /**
         * The write stopped part-way - the jar barrier's budget ran out, a
         * removal or a site's localStorage clear failed - AFTER at least one
         * cookie had reached the jar. What was written is kept, and the jar
         * was pushed to the hosts as it stands; importing again finishes the
         * rest. Nothing written is one of the reasons above instead.
         */
        | "incomplete";
    }
  /**
   * The desktop's own confirmation - a native dialog main draws over every
   * window, naming the source and how many sites the request validated to -
   * was declined. Nothing was read or written; the dialog stays on the
   * Choose step. The renderer may ASK for a replacement of saved logins, but
   * a native dialog it cannot draw or dismiss is what turns the ask into a
   * decision, exactly as for clearing a site or forgetting every login.
   */
  | { readonly status: "cancelled" };

export interface BrowserViewCapturePageResult extends BrowserViewTileKey {
  readonly mediaType: string;
  readonly base64: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly capturedAt: number;
}

export type {
  BrowserViewElementBoundingBox,
  BrowserViewElementCapture,
  BrowserViewElementStyle,
} from "@traycer/protocol/persistence/epic/schemas";

/**
 * How far along one main-owned `browser.sessions` stream is, as the renderer
 * renders it. Lives here rather than beside the renderer's reducer because
 * main is what computes it now and this is the IPC payload's own contract.
 */
export type BrowserSessionsLifecycle =
  | "connecting"
  | "live"
  | "reconnecting"
  | "closed"
  | "failed"
  /**
   * The host has no `browser.sessions` at all (a release before browsers
   * existed). Distinct from `failed` because it is a statement about the
   * host's capability, not about this attempt: no retry can change it, and
   * the only remedy is updating the host.
   */
  | "unsupported";

export const BROWSERS_UNSUPPORTED_MESSAGE =
  "This host doesn't support browsers. Update Traycer Host to use browser tabs here.";

export const BROWSERS_APP_OUTDATED_MESSAGE =
  "This app is too old for this host's browsers. Update the Traycer app to use browser tabs here.";

/**
 * Which side the INCOMPATIBLE close says to update. A host from before
 * browsers existed is the common case (no guidance, or host-should-upgrade);
 * a host whose `browser.sessions` moved past what this app speaks is the
 * other, and telling that user to update the host would send them the wrong
 * way.
 */
function unsupportedBrowsersMessage(reason: StreamCloseReason | null): string {
  const guidance =
    reason?.kind === "fatalError" ? reason.details.upgradeGuidance : null;
  return guidance !== null &&
    guidance.clientShouldUpgrade &&
    !guidance.hostShouldUpgrade
    ? BROWSERS_APP_OUTDATED_MESSAGE
    : BROWSERS_UNSUPPORTED_MESSAGE;
}

/**
 * The lifecycle a stream's connection status reads as, and the message that
 * goes with it.
 *
 * Both sides compute it: main for every desktop stream, and the renderer for
 * the direct one it still owns on a shell with no main process. One home, so
 * the two cannot drift into disagreeing about what `reconnecting` looks like.
 */
export function browserSessionsLifecycle(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
): BrowserSessionsLifecycle {
  if (isMethodIncompatibleClose(reason)) return "unsupported";
  if (reason?.kind === "fatalError") return "failed";
  if (status === "open") return "live";
  if (status === "reconnecting") return "reconnecting";
  if (status === "closed") return "closed";
  return "connecting";
}

export function browserSessionsError(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
): string | null {
  if (isMethodIncompatibleClose(reason)) {
    return unsupportedBrowsersMessage(reason);
  }
  if (reason?.kind === "fatalError") return reason.details.reason;
  if (status === "reconnecting") return "Reconnecting browser sessions.";
  if (status === "closed") return "Browser sessions stream closed.";
  return null;
}

/** The slice of stream state a refusal is decided from. */
export interface BrowserSessionsRefusalInput {
  readonly lifecycle: BrowserSessionsLifecycle;
  readonly errorMessage: string | null;
}

/**
 * Why an action that needs a live stream is refused right now. One string
 * for every surface that opens a tab, so a host without browsers is told the
 * same thing from the "+" button, the empty state and the command palette -
 * and the same thing the panel's own unavailable state already shows, which
 * is why an unsupported stream's refusal is its recorded message.
 */
export function browserSessionsRefusal(
  sessions: BrowserSessionsRefusalInput | null,
): string {
  if (sessions?.lifecycle !== "unsupported") {
    return "Browsers are not connected yet.";
  }
  return sessions.errorMessage ?? BROWSERS_UNSUPPORTED_MESSAGE;
}

/**
 * What main answers an open with when the window already holds its allowance
 * of `browser.sessions` streams.
 *
 * Shared rather than a literal in main, because the renderer has to tell this
 * `failed` apart from every other one and the difference decides what a
 * failure MEANS for the window's capacity. A cap refusal is answered before a
 * stream is created, so it can never have freed anything; a failure to OPEN is
 * reported by a stream main admitted and is dropping, which hands its place
 * back to the window. The renderer re-asks the refused on the second and must
 * not on the first - re-asking on a refusal that freed nothing is a spin
 * between two coordinators that can only refuse each other.
 *
 * It is a sufficient condition and not an exact one, deliberately: a fatal the
 * HOST closed the stream with also reads as "not a cap refusal" while main
 * still holds the registration. That costs one open per failure and cannot
 * spin, because the refusal it produces is this message again - which sweeps
 * nothing. The reverse mistake could not be made safe, so this is the side to
 * be imprecise on.
 */
export const BROWSER_SESSIONS_WINDOW_CAP_MESSAGE =
  "This window has too many browser sessions open.";

/** Was this `failed` the per-window stream cap turning an open away? */
export function isBrowserSessionsWindowCapRefusal(
  errorMessage: string | null,
): boolean {
  return errorMessage === BROWSER_SESSIONS_WINDOW_CAP_MESSAGE;
}

/** What main answers an open with for a host its directory does not list. */
export const BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE =
  "This host is not in the directory.";

/**
 * Did main turn this open away for a reason of its own, one that says nothing
 * of whether the host can be reached?
 */
export function isBrowserSessionsRefusedByMain(
  errorMessage: string | null,
): boolean {
  return (
    isBrowserSessionsWindowCapRefusal(errorMessage) ||
    errorMessage === BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE
  );
}

/**
 * The renderer's name for one stream. Main keys its own streams by this plus
 * the sender's window id, and never dedupes across windows: one subscriber is
 * one Electron lifecycle owner, so collapsing two windows onto one would put
 * both windows' native tabs on a single route.
 *
 * `hostId` is an ID, not a directory row. Main resolves the row itself with
 * the bearer it already holds, because that row carries the host's static
 * Noise key - a renderer-supplied one would let a compromised renderer point
 * main's jar stream at a host it controls.
 */
export interface BrowserSessionsStreamKey {
  /**
   * Which inventory this stream speaks for: one epic's, or the device's
   * epic-less `independent` one. It is the stream's whole authorization scope
   * on the host, so two scopes are two streams even on one host and identity.
   */
  readonly scope: HostResourceScope;
  readonly hostId: string;
  /**
   * The signed-in owner identity the renderer keys its coordinator by. Opaque
   * to main, which only uses it to keep two identities' streams apart.
   */
  readonly identityKey: string;
}

/**
 * The scope's contribution to a map key, as a fixed-arity tuple rather than the
 * scope object itself.
 *
 * `JSON.stringify` preserves INSERTION order, so `{ kind, epicId }` and
 * `{ epicId, kind }` - the same scope, written by two call sites - would encode
 * to two different keys, and the refcounted coordinator would open a second
 * stream for an inventory it already had. Flattening to `[kind, epicId|null]`
 * takes the field order out of the encoding.
 */
export function browserSessionsScopeKeyParts(
  scope: HostResourceScope,
): readonly [string, string | null] {
  return scope.kind === "epic"
    ? [scope.kind, scope.epicId]
    : [scope.kind, null];
}

/**
 * The one map-key encoding for each of the two identities main and the renderer
 * both index by. Both sides used to spell them separately - `JSON.stringify` in
 * main, a joined string in the renderer - which is a silent-collision seam
 * around a value that decides which live socket or native guest a request
 * reaches. `JSON.stringify` over the fields in a fixed order is injective for
 * arbitrary strings, which a separator join is not.
 */
export function browserSessionsStreamKeyId(
  key: BrowserSessionsStreamKey,
): string {
  return JSON.stringify([
    ...browserSessionsScopeKeyParts(key.scope),
    key.hostId,
    key.identityKey,
  ]);
}

export function browserViewNativeTabKeyId(
  key: BrowserViewNativeTabKey,
): string {
  return JSON.stringify([key.hostId, key.sessionId, key.tabId]);
}

export interface BrowserSessionsStreamSend {
  readonly key: BrowserSessionsStreamKey;
  readonly frame: BrowserSessionsUxClientFrame;
}

/**
 * Everything main forwards to the window that opened a stream. `frame` is
 * typed as the UX projection, so a jar frame cannot be forwarded by mistake -
 * the protocol's `BrowserSessionsUxServerFrame` is an `Exclude` with a
 * `never` assertion over every cookie-bearing field.
 */
export type BrowserSessionsStreamEvent =
  | {
      readonly kind: "status";
      readonly continuity: StreamContinuity;
      readonly lifecycle: BrowserSessionsLifecycle;
      readonly errorMessage: string | null;
      readonly remoteDesktopPlacementPending: boolean;
      readonly supportsReopenTabHere: boolean;
      readonly supportsNativeBrowserShape?: boolean;
      readonly supportsSharedAgentInput?: boolean;
    }
  | { readonly kind: "frame"; readonly frame: BrowserSessionsUxServerFrame }
  | {
      readonly kind: "tabBound";
      readonly capability: BrowserViewNativeTabCapability;
    }
  | {
      readonly kind: "tabReleased";
      readonly capability: BrowserViewNativeTabCapability;
    };

export interface BrowserSessionsStreamEventEnvelope {
  readonly key: BrowserSessionsStreamKey;
  readonly event: BrowserSessionsStreamEvent;
}

export interface BrowserViewBridge {
  setReservedChords(chords: readonly BrowserViewReservedChord[]): Promise<void>;
  findInPage(input: BrowserViewFindRequest): Promise<void>;
  stopFindInPage(input: BrowserViewFindStop): Promise<void>;
  cancelDownload(input: BrowserViewDownloadCancel): Promise<void>;
  trustCertificate(input: BrowserViewCertificateTrust): Promise<void>;
  capturePage(input: BrowserViewTileKey): Promise<BrowserViewCapturePageResult>;
  startAnnotation(
    input: BrowserAnnotationStartInput,
  ): Promise<BrowserAnnotationStartResult>;
  cancelAnnotation(input: BrowserViewTileKey): Promise<void>;
  setAnnotationTargetChatLabel(
    input: BrowserAnnotationSetTargetChatLabelInput,
  ): Promise<void>;
  reportAnnotationAttachResult(
    input: BrowserAnnotationAttachResultInput,
  ): Promise<void>;
  /**
   * Does this machine keep browser logins across restarts? On by default,
   * Chrome-style; the only way it is false is the user turning it off in
   * Settings, and the answer is per-machine (desktop userData), never per
   * account.
   */
  getSaveLogins(): Promise<boolean>;
  /**
   * Turns saving on or off and moves every live `primary` tile onto the jar the
   * new answer names, at the same URL. Nothing is copied either way: turning it
   * off leaves the `persist:` jar on disk untouched, turning it on drops the
   * in-memory one. Returns the settled value.
   */
  setSaveLogins(enabled: boolean): Promise<boolean>;
  /**
   * "Forget all browser logins" (spec §6.5), this machine's half: record the
   * forget in the durable ledger, clear the `primary` jars - the durable
   * partition always, and the ephemeral one the live guests are on when saving
   * is off, which otherwise keeps them signed in until the app restarts - drop
   * the remembered localStorage origins, and recreate the open primary tiles at
   * their URLs on the empty jar.
   *
   * Called by Settings alongside the `forgetLogins` frame that shreds each
   * connected host's slice; there is no host fan-out any more (universal-sign-in
   * decision 6). The ledger is what reaches a host that was disconnected, and
   * it is written before a cookie moves so an in-flight observation for a
   * forgotten site cannot land behind the clear.
   *
   * Answers whether the user CONFIRMED. Main raises the native dialog (the
   * renderer is not a trustworthy place to gate the most destructive action
   * the browser surface has), so `false` means nothing was touched here and
   * the caller must not send the host frames either.
   */
  forgetLogins(): Promise<boolean>;
  /**
   * The person's role on task `epicId` stopped being editable in this window:
   * main closes that task's real tabs here. It touches no other task's tab
   * and no connection; a tab of the task in a window that did not ask stays.
   */
  closeRealTabsOfTask(epicId: string): Promise<void>;
  /**
   * "Clear cookies for this site" (spec §6.5): removes the tile's registrable
   * domain from the shared `primary` jars - cookies and the localStorage of
   * every remembered origin under it - and reports the emptied slice to the
   * host as one delta, which is what turns it into tombstones. The durable jar
   * always, and the ephemeral one as well when saving is off, since it is the
   * one the live tiles are on then. A tile with no site to name - a private
   * session, or a non-http(s) page - is a no-op.
   */
  clearSite(input: BrowserViewTileKey): Promise<void>;
  /**
   * Opens (or adopts) the main-owned `browser.sessions` stream for this
   * window and this key. Idempotent per key: a second call from the same
   * window is the same stream.
   *
   * The stream lives in main because the jar does - every cookie-bearing
   * frame on it is produced and consumed there, and this renderer sees only
   * the UX projection (browser-security-hardening H10, root cause C).
   *
   * A host id and an epic, and nothing else. The signed-in user is main's own
   * (it holds the desktop auth session), for the same reason the directory row
   * is: anything the renderer states here is something a compromised renderer
   * could state differently.
   */
  openSessionsStream(key: BrowserSessionsStreamKey): Promise<void>;
  closeSessionsStream(key: BrowserSessionsStreamKey): Promise<void>;
  /** One user-initiated request onto that stream. */
  sendSessionsFrame(input: BrowserSessionsStreamSend): Promise<void>;
  onSessionsStreamEvent(
    handler: (envelope: BrowserSessionsStreamEventEnvelope) => void,
  ): { dispose: () => void };
  /**
   * "Clear" on one row of Settings > Browser: signs the user out of that site
   * on every host this process holds a stream to.
   *
   * Main confirms it and main sends the frames. It is forget-all one domain
   * at a time as far as a host's slice is concerned, so it may not be a frame
   * a renderer can mint (H05's residual for H10). Answers whether the user
   * confirmed.
   */
  clearSavedLoginSite(domain: string): Promise<boolean>;
  /**
   * Import logins from another browser on this machine, in three calls that
   * mirror the dialog's steps. `listLoginImportSources` discovers installed
   * browsers and profiles; `pickLoginImportFile` opens the native file dialog
   * from main so the renderer never names a path; `scanLoginImportSource`
   * reads metadata only and never prompts; `importLogins` is the one call
   * that opens the OS credential store, decrypts, and writes the durable
   * `primary` jar with the cookie-delta observer muted. None of the four ever
   * rejects: every failure is a result value, because a rejected invoke's
   * message is logged and reported and a cookie must never travel that way.
   */
  listLoginImportSources(): Promise<readonly LoginImportSource[]>;
  /** Null when no file was picked: the user cancelled, or the dialog could not open. */
  pickLoginImportFile(): Promise<LoginImportSource | null>;
  scanLoginImportSource(sourceId: string): Promise<LoginImportScan>;
  /**
   * Only domains the scan the request quotes (`scanId`) listed under `sites`
   * are honoured (its `excluded` Google sites too, only with
   * `includeDeviceBound`); anything else is dropped in main, and a token the
   * desktop no longer holds, or one taken of another source, is refused as
   * `unreadable`. The user chooses from what THIS window was shown, not from
   * a later scan another window took of the same source.
   *
   * The push to the hosts is main's, like every other jar action: the write
   * runs with the delta observer muted, so nothing would reach a host on its
   * own, and `notifiedHosts` reports what main's capture actually placed.
   */
  importLogins(input: LoginImportRequest): Promise<LoginImportResult>;
  onFindChange(handler: (change: BrowserViewFindChange) => void): {
    dispose: () => void;
  };
  onDownloadChange(handler: (change: BrowserViewDownloadChange) => void): {
    dispose: () => void;
  };
  onCertificateError(
    handler: (change: BrowserViewCertificateErrorChange) => void,
  ): {
    dispose: () => void;
  };
  onOpenTileRequest(handler: (change: BrowserViewOpenTileRequest) => void): {
    dispose: () => void;
  };
  /** A browser-scoped reserved chord fired inside a focused guest page. */
  onTileCommand(handler: (event: BrowserViewTileCommandEvent) => void): {
    dispose: () => void;
  };
  /** The native guest received focus, which bypasses the renderer DOM. */
  onTileFocused(handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  };
  /**
   * The person pressed, typed or scrolled inside the native guest. Unlike
   * focus, which the window hands back to the guest on every return, this is
   * someone using the tab here.
   */
  onTileInteracted(handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  };
  onSnapshotInvalidated(
    handler: (change: BrowserViewSnapshotInvalidatedChange) => void,
  ): {
    dispose: () => void;
  };
  /**
   * Ticket 04 exit-edge handshake: fires once for a tile that WAS parked,
   * when the un-parked native view's first composited frame lands - the
   * renderer's cue to drop the stand-in it kept mounted since occlusion. A
   * tile released without ever parking never reaches here; it restores
   * through `restoredTiles` on the occlude/release return value instead.
   */
  onOverlayTileRestored(handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  };
  onAnnotationEvent(
    handler: (change: BrowserAnnotationSessionIpcEvent) => void,
  ): {
    dispose: () => void;
  };
  onAnnotationAttached(
    handler: (change: BrowserAnnotationAttachedIpcEvent) => void,
  ): {
    dispose: () => void;
  };
  attachSurface(input: BrowserViewAttachSurface): Promise<void>;
  detachSurface(input: BrowserViewDetachSurface): Promise<void>;
  controlElectronTab(input: BrowserViewElectronTabControl): Promise<void>;
  startPipCapture(input: PipCaptureStartInput): Promise<void>;
  stopPipCapture(): Promise<void>;
  onPipCaptureFrame(
    handler: (
      frame: BrowserScreencastServerFrame,
      jpegBytes: Uint8Array | null,
    ) => void,
  ): { dispose: () => void };
  onNativeTabStatusChange(
    handler: (change: BrowserViewNativeTabStatusChange) => void,
  ): { dispose: () => void };
  onGuestMountRequested(
    handler: (request: BrowserViewGuestMountRequested) => void,
  ): { dispose: () => void };
  onGuestReleaseRequested(
    handler: (request: BrowserViewGuestReleaseRequested) => void,
  ): { dispose: () => void };
  onGuestViewportRequested(
    handler: (request: BrowserViewGuestViewportEvent) => void,
  ): { dispose: () => void };
  reportGuestViewportResult(
    input: BrowserViewGuestViewportResult,
  ): Promise<void>;
  onGuestDrawHoldRequested(
    handler: (request: BrowserViewGuestDrawHoldRequested) => void,
  ): { dispose: () => void };
  onGuestDrawHoldReleased(
    handler: (request: BrowserViewGuestDrawHoldReleased) => void,
  ): { dispose: () => void };
  reportGuestDrawHoldApplied(
    input: BrowserViewGuestDrawHoldApplied,
  ): Promise<void>;
  onGuestFrameRehideRequested(
    handler: (request: BrowserViewGuestFrameRehideRequested) => void,
  ): { dispose: () => void };
  reportGuestFrameRehide(
    input: BrowserViewGuestFrameRehideResult,
  ): Promise<void>;
  onPagePromptChange(handler: (change: BrowserViewPagePromptChange) => void): {
    dispose: () => void;
  };
  answerPagePrompt(input: BrowserViewPagePromptAnswer): Promise<void>;
  onPasskeyPickerChange(
    handler: (change: BrowserViewPasskeyPickerChange) => void,
  ): { dispose: () => void };
  answerPasskeyPicker(input: BrowserViewPasskeyPickerAnswer): Promise<void>;
  onGuestInputHeld(handler: (change: BrowserViewGuestInputHeld) => void): {
    dispose: () => void;
  };
  reportGuestHeldInput(input: BrowserViewGuestHeldInputReport): Promise<void>;
  onAgentFocusSignal(handler: (signal: BrowserViewAgentFocusSignal) => void): {
    dispose: () => void;
  };
  reportAgentFocus(input: BrowserViewAgentFocusReport): Promise<void>;
}
