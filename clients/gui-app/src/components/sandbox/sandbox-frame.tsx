import type {
  CanvasPanGesture,
  CanvasZoomGesture,
} from "@/lib/sandbox/canvas-bridge";
import type {
  CanvasPageError,
  CanvasElement,
  CanvasTextSelection,
} from "@/lib/sandbox/canvas-bridge";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type RefObject,
} from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { getClientAppVersionLabel } from "@/lib/app-version";
import { inAppPage, postToFrame } from "@/lib/canvas-page";
import { attachGuestFramePressRelay } from "@/lib/guest-frame-press-relay";
import { attachWaitingFrameFocusReturn } from "@/lib/waiting-frame-focus-return";
import { readCssVar } from "@/lib/css-color";
import { getResolvedTheme, subscribeResolvedTheme } from "@/lib/theme-applier";
import { isMac } from "@/lib/keybindings/platform";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import { notePictureInPictureEntered } from "@/lib/picture-in-picture-return";
import {
  SANDBOX_SCROLL_GESTURE_EVENT,
  SandboxBridgeHost,
  type SandboxAppRequestHandler,
  type SandboxArtifactLink,
  type SandboxDisplayMode,
  type SandboxHostContext,
  type SandboxHtmlScroll,
  type SandboxKind,
  type SandboxScrollDirection,
  type SandboxWheel,
  type SandboxShortcutPress,
  type SandboxSize,
  type SandboxStatus,
} from "@/lib/sandbox/bridge-host";
import {
  sandboxForwardedShortcuts,
  type ForwardedShortcut,
} from "@/lib/sandbox/forwarded-shortcuts";
import { useFullscreenBlocker } from "@/lib/sandbox/overlay-owner";
import { reportHistoryGestureFrameWheel } from "@/components/layout/shell/desktop-history-frame-wheel";
import {
  artifactContentPolicy,
  mcpAppContentPolicy,
  pageContentPolicy,
  type McpAppCsp,
  type SandboxNetworkPolicy,
} from "@/lib/sandbox/mcp-csp";
import {
  sandboxAllowAttribute,
  sandboxLoaderBaseUrl,
  sandboxLoaderUrl,
  type SandboxPermission,
} from "@/lib/sandbox/sandbox-url";
import {
  PAGE_INSET_TOP_VARIABLE,
  sandboxTheme,
  type SandboxTheme,
} from "@/lib/sandbox/theme-map";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { cn } from "@/lib/utils";
import { useGuestFramePressRelay } from "@/hooks/ui/use-guest-frame-press-relay";
import { holdTileSurfaceLiveFrame } from "@/components/epic-canvas/surface-host/tile-surface-holds";
import { ReturnToVideoTileContext } from "@/components/epic-canvas/renderers/return-to-video-tile-context";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useThemeRevision } from "@/providers/use-theme-revision";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  ArtifactServer,
  resolveManifestPath,
  buildArtifactAddress,
  type ArtifactManifest,
  type ArtifactManifestEntry,
  type ArtifactReadSpan,
  type ArtifactOutsideReferenceResolver,
} from "@/lib/sandbox/artifact-serving";
import { useReadRetries } from "@/components/html-artifact/use-awaited-read";
import {
  isArtifactPath,
  isOnArtifactPagesSite,
} from "@/lib/sandbox/artifact-serving/artifact-address";
import {
  mountArtifact,
  type ArtifactMount,
} from "@/lib/sandbox/artifact-serving/mount-registry";
import { ArtifactPagesUnsupportedError } from "@/lib/sandbox/artifact-pages/worker-artifacts";
import { SandboxLinkConfirm } from "./sandbox-link-confirm";

type ReadFailure = "failing" | "unreachable";
export type DocumentRead = "reading" | "arrived" | ReadFailure;

export type SandboxSource =
  | { readonly kind: "html"; readonly html: string }
  | {
      readonly kind: "artifact";
      readonly canvas?: boolean;
      /**
       * With `canvas`: an html page a reader can comment on, not a board. It
       * keeps its links and opens for reading; the comment tool is a mode the
       * loaded page is switched into.
       */
      readonly canvasLinks?: "native";
      readonly artifactId: string;
      /** POSIX path from the artifacts tree root; empty for a top-level artifact. */
      readonly treePath: string;
      /** Manifest path of the document to open, including loose HTML files. */
      readonly entryPath: string;
      readonly manifest: ArtifactManifest;
      readonly readSpan: ArtifactReadSpan;
      readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
    };

function sameSource(previous: SandboxSource, next: SandboxSource): boolean {
  if (previous.kind === "html")
    return next.kind === "html" && previous.html === next.html;
  return (
    next.kind === "artifact" &&
    previous.artifactId === next.artifactId &&
    previous.treePath === next.treePath &&
    previous.entryPath === next.entryPath &&
    previous.canvas === next.canvas &&
    previous.canvasLinks === next.canvasLinks &&
    previous.manifest === next.manifest &&
    previous.readSpan === next.readSpan &&
    previous.resolveOutsideReference === next.resolveOutsideReference
  );
}

/**
 * Moves a served plain-html artifact between its pages inside the same frame.
 * Paths are relative to the artifact's folder.
 */
export interface SandboxPageNavigation {
  /** The page to show; the frame loads it when it is not already showing. */
  readonly path: string;
  /**
   * Bumped by each Back, Home or retry, so asking again for the page the frame
   * last showed still reloads it after the frame wandered off to a missing
   * page, or after a read of that very page failed.
   */
  readonly visit: number;
  /** The frame now shows this page, whoever moved it there. */
  readonly onNavigate: (path: string) => void;
  readonly onPageMissing: () => void;
  readonly onPageUnreachable: () => void;
  readonly onPageWaiting?: (path: string) => void;
}

/** A page path relative to `treePath`, `../` included, as a tree path. */
function pageTreePath(treePath: string, path: string): string {
  const segments = treePath === "" ? [] : treePath.split("/");
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
}

interface ServedFrame {
  readonly generation: number;
  /**
   * The artifact's own origin when a worker on a separate site serves it, in a
   * browser tab; `null` on a shell that serves an opaque frame.
   */
  readonly siteOrigin: string | null;
  /** How many times the page was loaded again after its worker was lost. */
  readonly relaunches: number;
  readonly url: string;
  /** The mount's address for another page of the same artifact. */
  readonly pageUrl: (path: string) => string;
  /** Whether `pageUrl` can address the page where the artifact now sits. */
  readonly fits: (path: string) => boolean;
  readonly nonce: string;
  readonly theme: SandboxTheme;
  readonly forwardedShortcuts: readonly ForwardedShortcut[];
}

interface SandboxFrameState {
  readonly source: SandboxSource;
  readonly content: string;
  readonly runnerHost: IRunnerHost | null;
  readonly generation: number;
}

/** The next frame state, or `null` while the mounted one still matches. An
 * equivalent replacement source keeps the generation, so the mounted document
 * is retained rather than reloaded. */
function advanceFrameState(
  frame: SandboxFrameState,
  next: Omit<SandboxFrameState, "generation">,
  isOnScreen: boolean,
  sourceEquivalent: SandboxFrameProps["sourceEquivalent"],
): SandboxFrameState | null {
  if (
    sameSource(frame.source, next.source) &&
    frame.content === next.content &&
    frame.runnerHost === next.runnerHost
  )
    return null;
  const adopted =
    frame.content === next.content &&
    frame.runnerHost === next.runnerHost &&
    sourceEquivalent?.(frame.source, next.source, isOnScreen) === true;
  return {
    ...next,
    generation: adopted ? frame.generation : frame.generation + 1,
  };
}

interface MountedFrame {
  readonly failedRead?: ReadFailure;
  /** The instance's React key, which stays through a reload in place. */
  readonly key: number;
  readonly frame: SandboxFrameState;
}

/**
 * A reload with `retainWhileReloading` has two frames mounted: the page on
 * screen, and behind it the replacement that takes its place once ready. A
 * page out of sight has nothing painted, so after the handover the old one
 * covers the new one until that has drawn itself.
 */
interface FrameReload {
  /** What the caller asks for now. */
  readonly latest: SandboxFrameState;
  /** What is on screen: `latest`, or the page a reload keeps meanwhile. */
  readonly presented: MountedFrame;
  /** The replacement for `presented` is mounted. */
  readonly overlapping: boolean;
  /**
   * The page just replaced: silent and out of reach, but still in sight until
   * `presented` has painted.
   */
  readonly leaving: MountedFrame | null;
}

function reloadInPlace(
  reload: FrameReload,
  latest: SandboxFrameState,
): FrameReload {
  return {
    ...reload,
    latest,
    presented: {
      key: reload.presented.key,
      frame: latest,
      failedRead:
        latest.generation === reload.presented.frame.generation
          ? reload.presented.failedRead
          : undefined,
    },
    overlapping: false,
  };
}

function advanceReload(
  reload: FrameReload,
  latest: SandboxFrameState,
  retain: boolean,
): FrameReload {
  const onScreen = reload.presented.frame;
  return retain &&
    latest.generation !== onScreen.generation &&
    latest.runnerHost === onScreen.runnerHost
    ? { ...reload, latest }
    : reloadInPlace(reload, latest);
}

/**
 * How many reloads may keep their old page at once, across the app: each holds
 * a second live page, and one shared stylesheet can reload every board.
 */
const MAX_RELOAD_OVERLAPS = 4;
let reloadOverlaps = 0;

/**
 * A waiting page too busy to answer is asked again after this long. Without
 * that, one missed answer would leave the old page up until the next change.
 */
const PRIME_RETRY_MS = 1_000;

/**
 * The longest a replaced page covers the new one. A window that shows nothing
 * paints nothing, and neither does a page left without any content.
 */
const LEAVING_LIMIT_MS = 1_000;

/** Returns the release, or `null` when every overlap is taken. */
function claimReloadOverlap(): (() => void) | null {
  if (reloadOverlaps >= MAX_RELOAD_OVERLAPS) return null;
  reloadOverlaps += 1;
  return () => {
    reloadOverlaps -= 1;
  };
}

function currentServedFrame(
  source: SandboxSource,
  frame: ServedFrame | null,
  generation: number,
): ServedFrame | null {
  return source.kind === "artifact" && frame?.generation === generation
    ? frame
    : null;
}

const OPAQUE_FRAME = { sandbox: "allow-scripts allow-forms" };

// A worker can serve a page only if the page keeps its origin. Grant this
// only on the separate pages site to protect the reader's app sign-in.
const PAGES_SITE_FRAME = {
  sandbox: "allow-scripts allow-forms allow-same-origin",
  // Cookies and storage that end with the frame, where the browser has it.
  // The starter's frame has it too, or the two would not share a worker.
  credentialless: true,
};
function frameIsolation(
  served: ServedFrame | null,
): typeof OPAQUE_FRAME | typeof PAGES_SITE_FRAME {
  return served === null || served.siteOrigin === null
    ? OPAQUE_FRAME
    : PAGES_SITE_FRAME;
}

/** A page that finished longer ago than this lost no file with its worker. */
const PAGE_FINISHED_MS = 1_000;
const LIFE_CHECK_MS = 2_000;
const MAX_RELAUNCHES = 3;

/** What the page in the frame now has shown of itself. */
interface PageLife {
  readonly started: boolean;
  readonly finishedAt: number | null;
}
const NO_LIFE: PageLife = { started: false, finishedAt: null };

/** A page loaded again, by a new generation or a relaunch, gets a new frame. */
function frameKey(generation: number, served: ServedFrame | null): string {
  return `${generation}:${served === null ? 0 : served.relaunches}`;
}

/** Said where this browser cannot run the worker artifact pages are served by. */
export const UNSUPPORTED_BROWSER_NOTICE =
  "This browser can't open this artifact. Open it in the desktop app.";

/** What stands in the frame's place where no artifact page can open. */
function unavailableNotice(
  source: SandboxSource,
  runnerHost: IRunnerHost | null,
  unsupported: boolean,
): string | null {
  if (source.kind !== "artifact") return null;
  if (runnerHost === null || runnerHost.sandboxArtifacts === null)
    return "This artifact opens in the desktop app.";
  return unsupported ? UNSUPPORTED_BROWSER_NOTICE : null;
}

export interface SandboxFrameProps {
  readonly onHtmlZoom?: (scale: number) => void;
  /** The title of the served plain-html page on show, empty without one. */
  readonly onHtmlTitle?: (title: string) => void;
  /** Where the reader is on a served plain-html page, after each scroll. */
  readonly onHtmlScroll?: (scroll: SandboxHtmlScroll) => void;
  readonly onCanvasZoom?: (gesture: CanvasZoomGesture) => void;
  readonly onCanvasPan?: (gesture: CanvasPanGesture) => void;
  readonly onDoubleClick?: (element: CanvasElement) => void;
  readonly onTextSelection?: (selection: CanvasTextSelection | null) => void;
  readonly onPageError?: (error: CanvasPageError) => void;
  readonly onRelativeLink?: (href: string) => void;
  /** A served file the page asked for and did not get, by its address there. */
  readonly onFileUnavailable?: (
    src: string,
    entry: ArtifactManifestEntry | null,
  ) => void;
  /** How the read of the page's own file goes. */
  readonly onDocumentRead?: (read: DocumentRead) => void;
  /** A served html page's link out of its artifact. */
  readonly onArtifactLink?: (
    link: SandboxArtifactLink,
    documentSignal: AbortSignal,
  ) => void;
  readonly source: SandboxSource;
  readonly kind: SandboxKind;
  readonly title: string;
  /** An MCP App's server, which the link confirm names; `null` otherwise. */
  readonly appName: string | null;
  readonly networkPolicy: SandboxNetworkPolicy;
  /** An MCP App's normalized CSP; ignored for pages and wireframes. */
  readonly appCsp: McpAppCsp | null;
  readonly permissions: readonly SandboxPermission[];
  /** `null` for pages and wireframes. */
  readonly appRequests: SandboxAppRequestHandler | null;
  readonly className: string;
  /** The frame's height in px, or `null` to fill its container. */
  readonly height: number | null;
  readonly onSize: (size: SandboxSize) => void;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onRequestTeardown: () => void;
  /** An MCP App's mode; pages and wireframes are always `"inline"`. */
  readonly displayMode: SandboxDisplayMode;
  /**
   * Hands over each bridge as it is created, and `null` once it is gone: an
   * MCP App row sends its tool notifications and its teardown through it.
   */
  readonly onBridge: ((bridge: SandboxBridgeHost | null) => void) | null;
  /** A served plain-html artifact's pages; `null` for everything else. */
  readonly pageNavigation: SandboxPageNavigation | null;
  /**
   * When a replacement source is declared equivalent to the one on screen -
   * the served bytes are unchanged, or the live document already adopted the
   * change in place - the frame keeps its mounted document instead of
   * reloading, and its mount serves the replacement's manifest through the
   * replacement's reader from then on.
   * `isOnScreen` is false while the page of `previous` still loads behind that
   * one, which has none of the changes adopted in place.
   */
  readonly sourceEquivalent?: (
    previous: SandboxSource,
    next: SandboxSource,
    isOnScreen: boolean,
  ) => boolean;
  /**
   * Changing this value forces a fresh mount, and so a fresh document, even
   * when the source is equivalent: a canvas board whose play stopped comes
   * back as its own page rather than wherever the played document went.
   */
  readonly remountKey?: string;
  /**
   * Keeps the page on screen through a reload, live and answering, until its
   * replacement is ready behind it, instead of showing nothing meanwhile. The
   * container must be positioned: the replacement waits over the same box.
   *
   * Called with the waiting page's bridge once its document has loaded, and
   * again for each later document, whenever this callback changes and after a
   * `false`. It gives that page what the one on screen holds and resolves
   * `true` once the page has it; the swap waits for that. Without it every
   * reload is in place.
   */
  readonly retainWhileReloading?: (
    bridge: SandboxBridgeHost,
  ) => Promise<boolean>;
  /**
   * The source of the page on screen, before that page's `onBridge`, and
   * `null` once it is gone. It trails `source` while a reload keeps the old
   * page.
   */
  readonly onSource?: (source: SandboxSource | null) => void;
  /**
   * Space in px an artifact page opens with above its content, for controls
   * floating over the frame's top edge. It is padding on the page's own
   * root, so it scrolls away with the page instead of hiding what is under
   * the controls; a change reaches the live page without a reload.
   */
  readonly pageInsetTop?: number;
  readonly ref: Ref<HTMLIFrameElement> | null;
}

const NO_PERMISSIONS: readonly SandboxPermission[] = [];

interface FramePolicy {
  /** `false` when an MCP App's declared CSP failed validation. */
  readonly valid: boolean;
  readonly csp: string | null;
}

function hostPlatform(
  runnerHost: IRunnerHost | null,
): SandboxHostContext["platform"] {
  if (runnerHost !== null && resolveDesktopPlatform(runnerHost) !== null) {
    return "desktop";
  }
  return isMobileApp() ? "mobile" : "web";
}

const INLINE_ONLY: readonly SandboxDisplayMode[] = ["inline"];
const APP_DISPLAY_MODES: readonly SandboxDisplayMode[] = [
  "inline",
  "fullscreen",
];

function assignRef(
  ref: Ref<HTMLIFrameElement> | null,
  node: HTMLIFrameElement | null,
): void {
  if (typeof ref === "function") ref(node);
  else if (ref !== null) ref.current = node;
}

/** Every frame of the app but the pages that wait behind another. */
function isFrameOnScreen(frame: HTMLIFrameElement): boolean {
  return !frame.hasAttribute("data-off-screen");
}

/** The nearest ancestor that scrolls: where a wheel the page gave up goes. */
function scrollContainerOf(element: Element): Element | null {
  const view = element.ownerDocument.defaultView;
  let node = element.parentElement;
  while (node !== null && view !== null) {
    const { overflowY, overflowX } = view.getComputedStyle(node);
    const scrolls =
      (/auto|scroll|overlay/.test(overflowY) &&
        node.scrollHeight > node.clientHeight) ||
      (/auto|scroll|overlay/.test(overflowX) &&
        node.scrollWidth > node.clientWidth);
    if (scrolls) return node;
    node = node.parentElement;
  }
  return element.ownerDocument.scrollingElement;
}

/**
 * `SandboxFrameProps.pageInsetTop`, carried as a theme variable: that puts it
 * in the first document, and every later change reaches the live page the
 * way a theme change does, without a reload.
 */
function withPageInset(
  theme: SandboxTheme,
  insetPx: number | undefined,
): SandboxTheme {
  if (insetPx === undefined || insetPx <= 0) return theme;
  return {
    ...theme,
    variables: {
      ...theme.variables,
      [PAGE_INSET_TOP_VARIABLE]: `${insetPx}px`,
    },
  };
}

function hostContextFor(
  theme: SandboxTheme,
  platform: SandboxHostContext["platform"],
  kind: SandboxKind,
  displayMode: SandboxDisplayMode,
): SandboxHostContext {
  return {
    theme: theme.colorScheme,
    styles: { variables: theme.variables },
    displayMode,
    availableDisplayModes: kind === "app" ? APP_DISPLAY_MODES : INLINE_ONLY,
    platform,
  };
}

/**
 * Re-dispatch a chord the page forwarded, as if it had been pressed on the
 * frame element: the app's keybinding provider listens on `window` in the
 * capture phase, so the event reaches it exactly like a native keydown. A
 * frame in a canvas page is pressed where the app's page hears it.
 */
function replayShortcut(
  iframe: HTMLIFrameElement,
  press: SandboxShortcutPress,
) {
  inAppPage(iframe).dispatchEvent(
    new KeyboardEvent("keydown", {
      key: press.key,
      code: press.code,
      ctrlKey: press.ctrl,
      metaKey: press.meta,
      altKey: press.alt,
      shiftKey: press.shift,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
}

/** The requested page uses the existing iframe and mount. */
function useServedPage({
  frameRef,
  bridgeRef,
  showingPageRef,
  pageLifeRef,
  served,
  pageNavigation,
}: {
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  readonly bridgeRef: RefObject<SandboxBridgeHost | null>;
  readonly showingPageRef: RefObject<string | null>;
  readonly pageLifeRef: RefObject<PageLife>;
  readonly served: ServedFrame | null;
  readonly pageNavigation: SandboxPageNavigation | null;
}): void {
  const path = pageNavigation?.path ?? null;
  const visit = pageNavigation?.visit ?? 0;
  const reportMissing = useEffectEvent(() => pageNavigation?.onPageMissing());
  useLayoutEffect(() => {
    const iframe = frameRef.current;
    if (served === null || path === null || iframe === null) return;
    if (path === showingPageRef.current) return;
    // A page with no address where the artifact now sits can't be opened;
    // the frame stays on the page it shows.
    if (!served.fits(path)) {
      reportMissing();
      return;
    }
    bridgeRef.current?.cancelArtifactLinkReads();
    showingPageRef.current = path;
    pageLifeRef.current = NO_LIFE;
    iframe.src = served.pageUrl(path);
  }, [frameRef, bridgeRef, showingPageRef, pageLifeRef, served, path, visit]);
}

/**
 * The one frame every agent page, wireframe and MCP App renders in.
 *
 * HTML sources use the bundled loader; artifacts use a registered document
 * URL. Both share the bridge. Only a verified page on the separate pages site
 * keeps its origin. HTML and all other artifact frames have opaque origins.
 * The frame is borderless and transparent. The page paints the transcript surface
 * itself, so it reads as part of the reply.
 *
 * A change of content (html, kind, policy, permissions) mounts a fresh frame
 * and bridge, in place or behind the page it replaces
 * (`retainWhileReloading`); a theme change is sent to the live page instead.
 */
export function SandboxFrame(props: SandboxFrameProps) {
  const { source, kind, networkPolicy, appCsp } = props;
  const runnerHost = useRunnerHostOrNull();
  const artifact = source.kind === "artifact";
  const artifactPolicySource = runnerHost?.sandboxArtifacts
    ? runnerHost.sandboxArtifacts.policySource
    : null;
  const declared = kind === "app" ? props.permissions : NO_PERMISSIONS;
  const loaderUrl = sandboxLoaderUrl(
    sandboxLoaderBaseUrl(runnerHost),
    declared,
  );
  const policy = useMemo((): FramePolicy => {
    if (artifact)
      return { valid: true, csp: artifactContentPolicy(artifactPolicySource) };
    if (kind !== "app") {
      return { valid: true, csp: pageContentPolicy(networkPolicy) };
    }
    const result = mcpAppContentPolicy(appCsp);
    return result.kind === "ok"
      ? { valid: true, csp: result.policy }
      : { valid: false, csp: null };
  }, [artifact, artifactPolicySource, kind, networkPolicy, appCsp]);

  // One frame element per content. Keyed by a generation, not by the content
  // itself, which can be a 25 MiB string.
  const content = `${loaderUrl}\n${kind}\n${networkPolicy}\n${policy.csp ?? ""}\n${props.remountKey ?? ""}`;
  const [reload, setReload] = useState((): FrameReload => {
    const frame = { source, content, runnerHost, generation: 0 };
    return {
      latest: frame,
      presented: { key: 0, frame },
      overlapping: false,
      leaving: null,
    };
  });
  const advanced = advanceFrameState(
    reload.latest,
    { source, content, runnerHost },
    reload.latest.generation === reload.presented.frame.generation,
    props.sourceEquivalent,
  );
  if (advanced !== null)
    setReload(
      advanceReload(reload, advanced, props.retainWhileReloading !== undefined),
    );

  const { latest, presented, leaving } = reload;
  const beginReload = useCallback(
    (pageOnScreen: boolean) => {
      const release = pageOnScreen ? claimReloadOverlap() : null;
      // `latest` as it was drawn. `current.latest` can still be the page before
      // it: when an update of less priority is waiting, React does not keep what
      // was set while drawing, and the reload would never begin.
      setReload((current) =>
        release === null
          ? reloadInPlace(current, latest)
          : { ...current, overlapping: true },
      );
      return release;
    },
    [latest],
  );
  const present = useCallback((generation: number): void => {
    setReload((current) =>
      current.latest.generation === generation &&
      current.presented.frame.generation !== generation
        ? {
            latest: current.latest,
            presented: { key: generation, frame: current.latest },
            overlapping: false,
            leaving: current.presented,
          }
        : current,
    );
  }, []);
  // A failed board has no document to prime. Retire both mounts and present
  // its source with the result of the attempt that just ended.
  // Staged keys are nonnegative. A distinct key also retires the failed iframe.
  const presentFailure = useCallback(
    (generation: number, failedRead: ReadFailure) => {
      setReload((current) =>
        current.latest.generation === generation &&
        current.presented.frame.generation !== generation
          ? {
              ...reloadInPlace(current, current.latest),
              presented: {
                key: -generation,
                frame: current.latest,
                failedRead,
              },
              leaving: null,
            }
          : current,
      );
    },
    [],
  );
  const dropLeaving = useCallback((): void => {
    setReload((current) =>
      current.leaving === null ? current : { ...current, leaving: null },
    );
  }, []);

  useEffect(() => {
    if (leaving === null) return;
    const limit = window.setTimeout(dropLeaving, LEAVING_LIMIT_MS);
    return () => window.clearTimeout(limit);
  }, [leaving, dropLeaving]);
  const superseded = presented.frame.generation !== latest.generation;
  const instances: (MountedFrame & { readonly stage: FrameStage })[] = [
    { ...presented, stage: "presented" },
  ];
  // The one leaving comes first, so it lets go before the new one hands over.
  if (leaving !== null) instances.unshift({ ...leaving, stage: "leaving" });
  if (superseded && reload.overlapping)
    instances.push({ key: latest.generation, frame: latest, stage: "waiting" });

  return instances.map(({ key, frame, stage, failedRead }) => (
    <SandboxFrameInstance
      key={key}
      caller={props}
      frame={frame}
      stage={stage}
      superseded={
        // The one leaving holds its overlap until it is gone.
        stage === "leaving" || (superseded && stage === "presented")
      }
      behindLeaving={leaving !== null}
      declared={declared}
      loaderUrl={loaderUrl}
      policy={policy}
      onSuperseded={beginReload}
      onReady={present}
      onFailed={presentFailure}
      failedRead={failedRead}
      onPainted={dropLeaving}
    />
  ));
}

/**
 * `waiting` loads out of sight, `presented` is the page on screen, and
 * `leaving` was, and covers it until it has painted.
 */
type FrameStage = "waiting" | "presented" | "leaving";

/** What a waiting page reported, for the moment it is presented. */
interface FrameReports {
  readonly status: SandboxStatus | null;
  readonly size: SandboxSize | null;
  readonly pageError: CanvasPageError | null;
  /** The files it did not get, by their address there. */
  readonly unavailable: ReadonlyMap<string, ArtifactManifestEntry | null>;
  readonly painted: boolean;
}
const NO_REPORTS: FrameReports = {
  status: null,
  size: null,
  pageError: null,
  unavailable: new Map(),
  painted: false,
};

/**
 * The box of a page whose mount isn't ready. It is there before the page is,
 * or everything below would move.
 */
function UnservedFrameBox(props: {
  readonly stage: FrameStage;
  readonly caller: SandboxFrameProps;
}) {
  const { height, className } = props.caller;
  if (props.stage !== "presented") return null;
  return (
    <div
      className={cn("w-full", height === null && "h-full", className)}
      style={{ height: height ?? undefined }}
    />
  );
}

/** A replacement mount can start long after the notice began its wait. */
function watchRegistration(
  ready: Promise<void>,
  overdue: () => void,
): () => void {
  const timer = window.setTimeout(overdue, 15_000);
  const clear = () => window.clearTimeout(timer);
  void ready.then(clear, clear);
  return clear;
}

/** Only a pending page releases its server after fifteen seconds off screen.
 * A delivered page has its own bridge and a final answer needs no more reads. */
function useDocumentAttempts({
  artifact,
  stage,
  served,
  frameGeneration,
}: {
  readonly artifact: boolean;
  readonly stage: FrameStage;
  readonly served: ServedFrame | null;
  readonly frameGeneration: number;
}) {
  const [attempt, setAttempt] = useState<{
    readonly failures: number;
    readonly settledAt: number;
    readonly run: () => void;
  } | null>(null);
  const visible = useReadRetries(
    attempt?.failures ?? null,
    attempt?.settledAt ?? 0,
    () => attempt?.run(),
  );
  const [released, setReleased] = useState(false);
  const hidden =
    artifact && !visible && stage === "presented" && served === null;
  useEffect(() => {
    if (!hidden) return;
    const timer = window.setTimeout(() => setReleased(true), 15_000);
    return () => window.clearTimeout(timer);
  }, [hidden, frameGeneration]);
  // A read can finish in the same render as the timer. Its URL still needs this mount.
  if (released && (visible || served !== null)) setReleased(false);

  return { released, setAttempt };
}

/** One mounted page: its artifact mount, its iframe and its bridge. */
function SandboxFrameInstance(props: {
  readonly caller: SandboxFrameProps;
  readonly frame: SandboxFrameState;
  readonly stage: FrameStage;
  /** A newer generation wants this page's place, or has it. */
  readonly superseded: boolean;
  /** A page that is leaving still covers the one on screen. */
  readonly behindLeaving: boolean;
  readonly declared: readonly SandboxPermission[];
  readonly loaderUrl: string;
  readonly policy: FramePolicy;
  /**
   * Asks to keep this page while its replacement loads. `null` when the reload
   * happens in place, else the release for when the overlap ends.
   */
  readonly onSuperseded: (pageOnScreen: boolean) => (() => void) | null;
  /** This waiting page can take the screen. */
  readonly onReady: (generation: number) => void;
  readonly onFailed: (generation: number, failedRead: ReadFailure) => void;
  readonly failedRead: ReadFailure | undefined;
  /** The page that took the screen has something to show there. */
  readonly onPainted: () => void;
}) {
  const {
    caller,
    stage,
    superseded,
    behindLeaving,
    declared,
    loaderUrl,
    policy,
    onSuperseded,
    onReady,
    onPainted,
  } = props;
  const { source, runnerHost, generation: frameGeneration } = props.frame;
  const {
    kind,
    title,
    networkPolicy,
    appRequests,
    className,
    height,
    displayMode,
    onSource,
    retainWhileReloading,
    ref: forwardedRef,
  } = caller;
  const artifact = source.kind === "artifact";

  // The one gate for what this page hands outward. It is open while the page
  // is the one on screen, and `caller` is reached only through it, except for
  // `appRequests`: an MCP App never waits behind another page.
  const gateRef = useRef(stage === "presented");
  const reportsRef = useRef(NO_REPORTS);
  const pageLifeRef = useRef(NO_LIFE);
  const outward = (): SandboxFrameProps | null =>
    gateRef.current ? caller : null;
  const [servedFrame, setServedFrame] = useState<ServedFrame | null>(null);
  /** The generation this browser cannot run the artifact worker for. */
  const [unsupported, setUnsupported] = useState<number | null>(null);
  const openLink = useOpenLink();
  // Store-backed rather than context-backed: wireframes also render inside
  // editor node views and previews that sit outside the theme provider.
  const resolvedTheme = useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedTheme,
    getResolvedTheme,
  );
  const themeRevision = useThemeRevision();
  const bindings = useKeybindingStore((s) => s.bindings);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // A press inside the frame reaches nothing in this document, so the usage
  // and resources popovers (and every other outside-dismissed overlay) stayed
  // open over an artifact page until the next click elsewhere.
  const readPressedFrame = useCallback(
    () => (gateRef.current ? frameRef.current : null),
    [],
  );
  useGuestFramePressRelay(readPressedFrame);
  useEffect(() => {
    if (stage === "presented") return;
    // This outlives the swap by a moment, in which the caller may move the
    // keyboard into the page on purpose.
    return attachWaitingFrameFocusReturn(
      () => (gateRef.current ? null : frameRef.current),
      isFrameOnScreen,
    );
  }, [stage]);
  const bridgeRef = useRef<SandboxBridgeHost | null>(null);
  // The link this frame's page is waiting on the reader for, and how to
  // answer it. The bridge allows one at a time.
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null);
  const settleLinkRef = useRef<((opened: boolean) => void) | null>(null);
  // No app takes fullscreen over the confirm while it is up.
  useFullscreenBlocker(confirmUrl !== null);

  const platform = hostPlatform(runnerHost);

  const pageInsetTop = artifact ? caller.pageInsetTop : undefined;
  const theme = useMemo(() => {
    // The values arrive through the cascade `getComputedStyle` reads, which
    // `theme-applier.ts` has already updated when the revision moves.
    themeRevision;
    return withPageInset(
      sandboxTheme(artifact ? "page" : kind, resolvedTheme, (token) =>
        readCssVar(document, token),
      ),
      pageInsetTop,
    );
  }, [artifact, kind, resolvedTheme, themeRevision, pageInsetTop]);

  const forwardedShortcuts = useMemo(
    () => sandboxForwardedShortcuts(bindings, isMac()),
    [bindings],
  );

  const setRef = useCallback(
    (frame: HTMLIFrameElement | null): (() => void) | undefined => {
      if (frame === null) return undefined;
      const assign = (node: HTMLIFrameElement | null): void => {
        frameRef.current = node;
        if (gateRef.current) assignRef(forwardedRef, node);
      };
      assign(frame);
      const release = holdTileSurfaceLiveFrame(frame);
      return () => {
        assign(null);
        release();
      };
    },
    [forwardedRef],
  );

  const onDoubleClick = useEffectEvent((element: CanvasElement) =>
    outward()?.onDoubleClick?.(element),
  );
  const onTextSelection = useEffectEvent(
    (selection: CanvasTextSelection | null) =>
      outward()?.onTextSelection?.(selection),
  );
  const onPageError = useEffectEvent((error: CanvasPageError) => {
    reportsRef.current = { ...reportsRef.current, pageError: error };
    outward()?.onPageError?.(error);
  });
  const onRelativeLink = useEffectEvent((href: string) =>
    outward()?.onRelativeLink?.(href),
  );
  const onArtifactLink = useEffectEvent(
    (link: SandboxArtifactLink, documentSignal: AbortSignal) =>
      outward()?.onArtifactLink?.(link, documentSignal),
  );
  const returnToVideoTile = use(ReturnToVideoTileContext);
  const onPictureInPictureEntered = useEffectEvent(() => {
    if (gateRef.current) notePictureInPictureEntered();
  });
  const onPictureInPictureLeft = useEffectEvent(() => {
    if (gateRef.current) returnToVideoTile?.();
  });
  const onSize = useEffectEvent((size: SandboxSize) => {
    reportsRef.current = { ...reportsRef.current, size };
    outward()?.onSize(size);
  });
  // Counts what can complete a waiting page: a proven document and a load.
  const [arrivals, setArrivals] = useState(0);
  const onArrival = useEffectEvent(() => {
    if (stage === "waiting") setArrivals((count) => count + 1);
  });
  const onStatus = useEffectEvent((status: SandboxStatus) => {
    reportsRef.current = { ...reportsRef.current, status };
    outward()?.onStatus(status);
    if (status !== "crashed") return;
    if (stage === "waiting") onReady(frameGeneration);
    if (stage !== "presented") return;
    // It has no paint to wait for.
    onPainted();
    // A page on screen that crashed is not worth keeping: its reload goes on in
    // its place, where Retry reaches it.
    if (superseded) onSuperseded(false);
  });
  // A disposed bridge answers nobody, so its confirm goes with it: a second
  // proxy-ready, a third load or a bad nonce disposes it while the frame stays
  // mounted, and the dialog must not outlive it. The bridge reports this
  // before it frees the app-wide confirm slot.
  const onBridgeStatus = useEffectEvent((status: SandboxStatus) => {
    if (status === "disposed") {
      settleLinkRef.current?.(false);
      settleLinkRef.current = null;
      setConfirmUrl(null);
    }
    if (status === "ready") {
      pageLifeRef.current = { started: true, finishedAt: performance.now() };
      onArrival();
    }
    onStatus(status);
  });
  const onRequestTeardown = useEffectEvent(() =>
    outward()?.onRequestTeardown(),
  );
  // The outcome belongs to this reader and page, even if another file's
  // edit or a hidden tab retires the server that received it.
  const pending = useRef<{
    readonly identity: string;
    readonly reader: ArtifactReadSpan;
    readonly warned: Map<string, Set<string>>;
    outcome: "unreachable" | { failures: number; settledAt: number };
  } | null>(null);
  const resume = useEffectEvent(
    (
      artifactSource: Extract<SandboxSource, { kind: "artifact" }>,
      page: string,
    ) => {
      const {
        artifactId,
        readSpan: reader,
        treePath,
        manifest,
      } = artifactSource;
      const path = page || "index.html";
      const identity = JSON.stringify([
        artifactId,
        pageTreePath(treePath, path),
        resolveManifestPath(manifest, path)?.sha256,
        caller.remountKey,
      ]);
      if (
        pending.current?.identity !== identity ||
        pending.current.reader !== reader
      ) {
        pending.current = {
          identity,
          reader,
          warned: new Map(),
          outcome:
            props.failedRead === "unreachable"
              ? "unreachable"
              : {
                  failures: props.failedRead === "failing" ? 1 : 0,
                  settledAt: Date.now(),
                },
        };
      }
      return pending.current;
    },
  );
  // The page the iframe is showing, so a page reached by a link is not
  // loaded a second time when the parent catches up with it. `null` once the
  // frame went somewhere that is not a page of the artifact.
  const showingPageRef = useRef<string | null>(null);
  const onDocumentStarted = useEffectEvent(() => {
    pageLifeRef.current = { started: true, finishedAt: null };
  });
  const onPageNavigate = useEffectEvent((path: string) => {
    pending.current = null;
    showingPageRef.current = path;
    outward()?.pageNavigation?.onNavigate(path);
  });
  const onPageMissing = useEffectEvent(() => {
    showingPageRef.current = null;
    outward()?.pageNavigation?.onPageMissing();
  });
  const onPageUnreachable = useEffectEvent(() => {
    // The bridge reports the linked document's address before its refusal.
    // React can still be showing the previous page in the toolbar.
    const page = showingPageRef.current;
    if (source.kind === "artifact" && page !== null)
      resume(source, page).outcome = "unreachable";
    outward()?.pageNavigation?.onPageUnreachable();
  });
  const onPageWaiting = useEffectEvent((path: string) => {
    showingPageRef.current = path;
    const pages = outward()?.pageNavigation;
    if (pages?.onPageWaiting) pages.onPageWaiting(path);
    else onPageUnreachable();
  });
  const onBridge = useEffectEvent((bridge: SandboxBridgeHost | null) =>
    outward()?.onBridge?.(bridge),
  );
  const onOpenLink = useEffectEvent((url: string): Promise<boolean> => {
    if (!gateRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      settleLinkRef.current = resolve;
      setConfirmUrl(url);
    });
  });
  const decideLink = (open: boolean): void => {
    const settle = settleLinkRef.current;
    settleLinkRef.current = null;
    if (open && confirmUrl !== null)
      void openLink(confirmUrl, "markdown", null);
    setConfirmUrl(null);
    settle?.(open);
  };
  const onShortcut = useEffectEvent((press: SandboxShortcutPress) => {
    const iframe = frameRef.current;
    if (iframe === null || !gateRef.current) return;
    const page = iframe.ownerDocument;
    if (page.activeElement !== iframe) return;
    // A canvas page goes on naming the frame it last focused after the app's
    // page takes the focus, so a frame there has the keyboard only while its
    // page has the focus too.
    if (page !== document && !page.hasFocus()) return;
    replayShortcut(iframe, press);
  });
  const onScrollGesture = useEffectEvent(
    (direction: SandboxScrollDirection) => {
      if (!gateRef.current) return;
      frameRef.current?.dispatchEvent(
        new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
          bubbles: true,
          detail: direction,
        }),
      );
    },
  );
  // The gesture is published before the scroll, so the container's follow
  // logic reads the move as the reader's and never corrects it back.
  const onWheel = useEffectEvent((wheel: SandboxWheel) => {
    const iframe = frameRef.current;
    if (iframe === null || !gateRef.current) return;
    if (reportHistoryGestureFrameWheel(iframe, wheel)) return;
    if (wheel.deltaY !== 0) {
      iframe.dispatchEvent(
        new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
          bubbles: true,
          detail: {
            direction: wheel.deltaY > 0 ? "toward-end" : "away-from-end",
            source: "wheel",
          },
        }),
      );
    }
    scrollContainerOf(iframe)?.scrollBy({
      left: wheel.deltaX,
      top: wheel.deltaY,
      behavior: "instant",
    });
  });
  const onCanvasZoom = useEffectEvent((gesture: CanvasZoomGesture) =>
    outward()?.onCanvasZoom?.(gesture),
  );
  const onCanvasPan = useEffectEvent((gesture: CanvasPanGesture) =>
    outward()?.onCanvasPan?.(gesture),
  );
  const onFirstPaint = useEffectEvent(() => {
    reportsRef.current = { ...reportsRef.current, painted: true };
    if (stage === "presented") onPainted();
  });
  const onHtmlZoom = useEffectEvent((scale: number) =>
    outward()?.onHtmlZoom?.(scale),
  );
  const onHtmlTitle = useEffectEvent((title: string) =>
    outward()?.onHtmlTitle?.(title),
  );
  const onHtmlScroll = useEffectEvent((scroll: SandboxHtmlScroll) =>
    outward()?.onHtmlScroll?.(scroll),
  );
  const onFileUnavailable = useEffectEvent(
    (src: string, entry: ArtifactManifestEntry | null) => {
      outward()?.onFileUnavailable?.(src, entry);
      if (stage !== "waiting") return;
      const { unavailable } = reportsRef.current;
      reportsRef.current = {
        ...reportsRef.current,
        unavailable: new Map(unavailable).set(src, entry),
      };
    },
  );
  // Replacing or releasing a server changes the work in progress, but
  // only the current page's outcome determines what the notice should say.
  const reportOutcome = useEffectEvent((registrationOverdue: boolean) => {
    const outcome = pending.current?.outcome;
    let read: DocumentRead = "reading";
    if (outcome === undefined) read = "arrived";
    else if (outcome === "unreachable") read = "unreachable";
    else if (outcome.failures > 0 || registrationOverdue) read = "failing";
    outward()?.onDocumentRead?.(read);
  });
  const initialInputs = useEffectEvent(() => ({
    source,
    kind,
    networkPolicy,
    policy,
    declared,
    theme,
    forwardedShortcuts,
    hostContext: hostContextFor(theme, platform, kind, displayMode),
    appRequests,
    runnerHost,
    pageNavigation: caller.pageNavigation,
    keptPath: caller.pageNavigation?.path ?? null,
    replacing: servedFrame !== null,
    stage,
    onFailed: props.onFailed,
  }));

  const pageSource = stage === "presented" ? source : null;
  useLayoutEffect(() => {
    if (pageSource === null) return;
    onSource?.(pageSource);
    return () => onSource?.(null);
  }, [pageSource, onSource]);

  const served = currentServedFrame(source, servedFrame, frameGeneration);
  // A page that was loading when its worker was lost has lost files, and asks
  // for none of them twice. It is loaded again in a NEW frame: Safari leaves
  // the old one stuck, even when its address is set again. The mount and its
  // cache stay, so the files already read are there at once.
  const relaunch = useEffectEvent((): void => {
    if (
      served === null ||
      served.relaunches >= MAX_RELAUNCHES ||
      reportsRef.current.status === "crashed"
    )
      return;
    // The page the reader is on. `null` leaves the address as it was.
    const asked = showingPageRef.current ?? caller.pageNavigation?.path ?? null;
    const page = asked !== null && served.fits(asked) ? asked : null;
    if (page !== null) showingPageRef.current = page;
    setServedFrame({
      ...served,
      relaunches: served.relaunches + 1,
      url: page === null ? served.url : served.pageUrl(page),
    });
  });
  const onWorkerBack = useEffectEvent((): void => {
    const { finishedAt } = pageLifeRef.current;
    if (
      finishedAt === null ||
      performance.now() - finishedAt <= PAGE_FINISHED_MS
    )
      relaunch();
  });

  const mountRef = useRef<ArtifactMount | null>(null);
  const { released, setAttempt } = useDocumentAttempts({
    artifact,
    stage,
    served,
    frameGeneration,
  });
  const mountedServer = useRef<ArtifactServer | null>(null);
  useLayoutEffect(() => {
    const inputs = initialInputs();
    if (inputs.source.kind !== "artifact") return;
    if (
      inputs.runnerHost === null ||
      inputs.runnerHost.sandboxArtifacts === null
    ) {
      onStatus("unsupported");
      return;
    }
    // A remount (new bytes or an explicit retry) keeps the reader on the page they were
    // reading rather than sending them back to the entry page, unless that
    // page no longer fits where the artifact is now.
    const {
      artifactId,
      treePath,
      manifest: serverManifest,
      entryPath,
    } = inputs.source;
    const fits = (path: string): boolean =>
      isArtifactPath(pageTreePath(treePath, path === "" ? "index.html" : path));
    const kept = inputs.keptPath;
    const page = kept !== null && fits(kept) ? kept : inputs.source.entryPath;
    if (!fits(page)) {
      onStatus("crashed");
      return;
    }
    const path = pageTreePath(treePath, page || "index.html");
    const attempt = resume(inputs.source, page);
    const previous = attempt.outcome;
    reportOutcome(false);
    if (released || previous === "unreachable") return;
    const nonce = crypto.randomUUID();
    const controller = new AbortController();
    const { signal } = controller;
    const waiting = inputs.stage === "waiting";
    const server = new ArtifactServer({
      treePath,
      manifest: inputs.source.manifest,
      warned: attempt.warned,
      readSpan: inputs.source.readSpan,
      resolveOutsideReference: inputs.source.resolveOutsideReference,
      document: {
        canvas: inputs.source.canvas,
        canvasLinks: inputs.source.canvasLinks,
        policySource: inputs.runnerHost.sandboxArtifacts.policySource,
        csp: inputs.policy.csp,
        theme: inputs.theme,
        nonce,
        shortcuts: inputs.forwardedShortcuts,
      },
      onFileUnavailable: (path, entry) =>
        onFileUnavailable(pageUrl(path), entry),
      onBoardReadFailed: waiting
        ? (requested, failure) => {
            if (!signal.aborted && requested === path)
              inputs.onFailed(frameGeneration, failure);
          }
        : undefined,
    });
    const { workerServing } = inputs.runnerHost.sandboxArtifacts;
    const mount = mountArtifact(inputs.runnerHost, server, artifactId);
    const origin = inputs.runnerHost.sandboxArtifacts.artifactOrigin({
      artifactId,
      mountId: mount.mountId,
    });
    if (
      workerServing !== null &&
      (origin === window.location.origin ||
        !isOnArtifactPagesSite(origin, artifactId))
    ) {
      mount.dispose();
      onStatus("crashed");
      return;
    }
    mountRef.current = mount;
    mountedServer.current = server;
    const interruptions = workerServing?.onInterrupted(({ mountId }) => {
      if (mountId === mount.mountId) onWorkerBack();
    });
    const pageUrl = (path: string): string =>
      buildArtifactAddress({
        origin,
        artifactId,
        mountId: mount.mountId,
        treePath: "",
        // An empty entry path names the folder's index page.
        path: pageTreePath(treePath, path === "" ? "index.html" : path),
      });
    showingPageRef.current = page;
    const open = (): void => {
      if (signal.aborted) return;
      pending.current = null;
      reportOutcome(false);
      setServedFrame({
        generation: frameGeneration,
        siteOrigin: workerServing === null ? null : origin,
        relaunches: 0,
        url: pageUrl(page),
        pageUrl,
        fits,
        nonce,
        theme: inputs.theme,
        forwardedShortcuts: inputs.forwardedShortcuts,
      });
    };
    const fail = (): void => {
      if (signal.aborted) return;
      if (waiting) inputs.onFailed(frameGeneration, "unreachable");
      else {
        attempt.outcome = "unreachable";
        reportOutcome(false);
        mount.dispose();
      }
    };
    const schedule = (failures: number, settledAt: number): void => {
      if (signal.aborted) return;
      if (failures > 0) {
        attempt.outcome = { failures, settledAt };
        reportOutcome(false);
      }
      const next = {
        failures,
        settledAt,
        run: () => {
          if (signal.aborted) return;
          setAttempt(null);
          void server.prepareDocument(path, signal).then(
            (answer) => {
              if (answer === "arrived") open();
              else if (answer === "waiting") schedule(failures + 1, Date.now());
              else fail();
            },
            () => schedule(failures + 1, Date.now()),
          );
        },
      };
      // Refresh a page already delivered even in a hidden pane. Only its
      // first read can run there, so a failure waits for the reader to return.
      if (failures === 0 && inputs.replacing) next.run();
      else setAttempt(next);
    };
    const stopWatching = watchRegistration(mount.ready, () =>
      reportOutcome(true),
    );
    void mount.ready.then(
      () => {
        if (signal.aborted) return;
        if (waiting) {
          open();
          return;
        }
        if (previous.failures > 0) {
          schedule(previous.failures, previous.settledAt);
          return;
        }
        reportOutcome(false);
        const ownEntry = (page || "index.html") === (entryPath || "index.html");
        if (
          ownEntry &&
          resolveManifestPath(serverManifest, page || "index.html") === null
        )
          return;
        schedule(0, Date.now());
      },
      (error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof ArtifactPagesUnsupportedError) {
          mount.dispose();
          setUnsupported(frameGeneration);
          // No read is coming: a wait left up would cover the notice.
          pending.current = null;
          reportOutcome(false);
          onStatus("unsupported");
          return;
        }
        fail();
      },
    );
    return () => {
      stopWatching();
      controller.abort();
      setAttempt(null);
      interruptions?.dispose();
      mountRef.current = null;
      mountedServer.current = null;
      mount.dispose();
    };
  }, [frameGeneration, released, setAttempt]);
  // An equivalent source keeps the mounted document, and the mount serves its
  // manifest through its reader from then on: a page read again later, after a
  // link or Back, gets the bytes a comment stamped into it in place, not the
  // ones mounted first, and from the computer that serves the task now.
  useLayoutEffect(() => {
    if (source.kind !== "artifact") return;
    mountedServer.current?.replaceManifest(source.manifest);
    mountedServer.current?.replaceReadSpan(source.readSpan);
  }, [source]);

  // A layout effect: the listeners must be on before the frame can post its
  // first message or fire its first load, and both are tasks that cannot run
  // between this commit and its layout effects.
  useLayoutEffect(() => {
    const inputs = initialInputs();
    if (!inputs.policy.valid) {
      // An MCP App whose declared CSP fails validation never renders.
      onStatus("crashed");
      return;
    }
    if (inputs.source.kind === "artifact" && served === null) return;
    const iframe = frameRef.current;
    const win = iframe?.ownerDocument.defaultView ?? null;
    if (iframe === null || win === null) return;
    const bridge = new SandboxBridgeHost({
      document:
        inputs.source.kind === "artifact"
          ? {
              kind: "served",
              canvas: inputs.source.canvas,
              nonce: served?.nonce ?? "",
              forwardedShortcuts: served?.forwardedShortcuts ?? [],
              pages:
                inputs.pageNavigation === null
                  ? null
                  : {
                      treePath: inputs.source.treePath,
                      onNavigate: onPageNavigate,
                      onPageMissing,
                      onPageUnreachable,
                      onPageWaiting,
                    },
            }
          : {
              kind: "loader",
              nonce: crypto.randomUUID(),
              resource: {
                html: inputs.source.html,
                kind: inputs.kind,
                networkPolicy: inputs.networkPolicy,
                csp: inputs.policy.csp,
                permissions: inputs.declared,
                theme: inputs.theme,
                forwardedShortcuts: inputs.forwardedShortcuts,
              },
            },
      hostContext:
        served === null
          ? inputs.hostContext
          : {
              ...inputs.hostContext,
              theme: served.theme.colorScheme,
              styles: { variables: served.theme.variables },
            },
      hostVersion: getClientAppVersionLabel(),
      post: (message) => postToFrame(iframe, message),
      events: {
        onHtmlZoom,
        onHtmlTitle,
        onHtmlScroll,
        onCanvasZoom,
        onCanvasPan,
        onPainted: onFirstPaint,
        onDoubleClick,
        onTextSelection,
        onDocumentStarted,
        onPageError,
        onRelativeLink,
        onArtifactLink,
        onPictureInPictureEntered,
        onPictureInPictureLeft,
        onStatus: onBridgeStatus,
        onSize,
        onOpenLink,
        onShortcut,
        onRequestTeardown,
        onScrollGesture,
        onWheel,
      },
      appRequests: inputs.appRequests,
    });
    bridgeRef.current = bridge;
    reportsRef.current = NO_REPORTS;
    pageLifeRef.current = NO_LIFE;
    bridge.setWaitingOffScreen(!gateRef.current);
    onBridge(bridge);
    const handleMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== iframe.contentWindow) return;
      const siteOrigin = served?.siteOrigin ?? null;
      if (siteOrigin !== null && event.origin !== siteOrigin) return;
      bridge.receive(event.data);
    };
    const handleLoad = (): void => {
      bridge.frameLoaded();
      onArrival();
    };
    win.addEventListener("message", handleMessage);
    iframe.addEventListener("load", handleLoad);
    // A frame in another page (a canvas page) announces a press into it in
    // that page; the relay for this page (`useGuestFramePressRelay`) never
    // hears it.
    const detachPressRelay =
      win === window
        ? null
        : attachGuestFramePressRelay(readPressedFrame, win.document);
    return () => {
      detachPressRelay?.();
      win.removeEventListener("message", handleMessage);
      iframe.removeEventListener("load", handleLoad);
      bridge.dispose();
      if (bridgeRef.current === bridge) bridgeRef.current = null;
      onBridge(null);
    };
  }, [frameGeneration, served, readPressedFrame]);

  // A page loaded again may lose its worker once more before it sends a word.
  // Files still on their way are not silence: the computer may be slow.
  useEffect(() => {
    if (
      served === null ||
      served.relaunches === 0 ||
      served.relaunches === MAX_RELAUNCHES
    )
      return;
    const timer = window.setInterval(() => {
      if (pageLifeRef.current.started) window.clearInterval(timer);
      else if (mountRef.current?.reading() === false) relaunch();
    }, LIFE_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [served]);

  useServedPage({
    frameRef,
    bridgeRef,
    showingPageRef,
    pageLifeRef,
    served,
    pageNavigation: caller.pageNavigation,
  });

  useLayoutEffect(() => {
    bridgeRef.current?.updateHostContext(
      hostContextFor(theme, platform, kind, displayMode),
    );
  }, [theme, platform, kind, displayMode, served]);

  const beginSuperseded = useEffectEvent(() =>
    onSuperseded(reportsRef.current.status === "ready"),
  );
  useLayoutEffect(() => {
    if (!superseded) return;
    return beginSuperseded() ?? undefined;
  }, [superseded]);

  useLayoutEffect(() => {
    const bridge = bridgeRef.current;
    if (
      stage !== "waiting" ||
      behindLeaving ||
      retainWhileReloading === undefined ||
      bridge?.documentSettled() !== true
    )
      return;
    let current = true;
    let retry = 0;
    const prime = (): void => {
      void retainWhileReloading(bridge).then((primed) => {
        if (!current || !bridge.documentSettled()) return;
        if (primed) onReady(frameGeneration);
        else retry = window.setTimeout(prime, PRIME_RETRY_MS);
      });
    };
    prime();
    return () => {
      current = false;
      window.clearTimeout(retry);
    };
  }, [
    stage,
    behindLeaving,
    retainWhileReloading,
    arrivals,
    onReady,
    frameGeneration,
  ]);

  // The gate moves in the commit that swaps the pages. The page leaving hands
  // back its frame and bridge as a reload does, then the page taking the
  // screen hands over its own and what it reported while it waited.
  const moveGate = useEffectEvent(() => {
    if (stage !== "presented") {
      assignRef(forwardedRef, null);
      onBridge(null);
      gateRef.current = false;
      // `inert` leaves the keyboard where it is, and keys would go on to this
      // page. Only now: handing back the frame lets the caller see that it had
      // the keyboard, and pass it on to the new page.
      const frame = frameRef.current;
      if (frame !== null && frame.ownerDocument.activeElement === frame)
        frame.blur();
      return;
    }
    gateRef.current = true;
    bridgeRef.current?.setWaitingOffScreen(false);
    if (frameRef.current !== null) assignRef(forwardedRef, frameRef.current);
    if (bridgeRef.current !== null) onBridge(bridgeRef.current);
    const { status, size, pageError, unavailable, painted } =
      reportsRef.current;
    reportOutcome(false);
    if (status !== null) caller.onStatus(status);
    if (size !== null) caller.onSize(size);
    if (pageError !== null) caller.onPageError?.(pageError);
    for (const [src, entry] of unavailable)
      caller.onFileUnavailable?.(src, entry);
    // A page that crashed has no paint to wait for.
    if (painted || status === "crashed") onPainted();
  });
  useLayoutEffect(() => {
    if (gateRef.current !== (stage === "presented")) moveGate();
  }, [stage]);

  if (!policy.valid) return null;
  const notice = unavailableNotice(
    source,
    runnerHost,
    unsupported === frameGeneration,
  );
  if (notice !== null) {
    return (
      <div className={cn("text-muted-foreground", className)}>{notice}</div>
    );
  }
  if (artifact && served === null)
    return <UnservedFrameBox stage={stage} caller={caller} />;

  return (
    <>
      <iframe
        // A reused frame would keep the old document's load count and its
        // policy container.
        key={frameKey(frameGeneration, served)}
        ref={setRef}
        // Only the page on screen goes by the name, so it finds one frame.
        title={stage === "presented" ? title : undefined}
        data-off-screen={stage === "presented" ? undefined : true}
        {...frameIsolation(served)}
        // The one leaving is only looked at: presses, wheels and the keyboard
        // go to the page underneath.
        inert={stage === "leaving"}
        src={served?.url ?? loaderUrl}
        allow={sandboxAllowAttribute(artifact, declared)}
        referrerPolicy="no-referrer"
        className={cn(
          "block w-full border-0 bg-transparent",
          height === null && "h-full",
          className,
          stage === "waiting" && "invisible absolute inset-0",
          // Opaque, as the container is, or a page without a background of
          // its own would show both. But not fully: Chromium doesn't draw a
          // page that is completely hidden, so the new one would never report
          // the paint that uncovers it.
          stage === "leaving" && "absolute inset-0 bg-card opacity-99",
        )}
        style={{ height: height ?? undefined }}
      />
      <SandboxLinkConfirm
        url={confirmUrl}
        kind={kind}
        appName={caller.appName}
        onDecide={decideLink}
      />
    </>
  );
}
