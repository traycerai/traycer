import { useRelayBlockedFor } from "@/hooks/host/use-relay-blocked-for";
import { REQUEST_TARGET } from "./request-look";
import { announceChatTimelineReveal } from "@/components/chat/chat-timeline-follow-latch";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import {
  AlertTriangle,
  AppWindow,
  Check,
  Code2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  RotateCw,
  ShieldAlert,
  X,
} from "lucide-react";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type { ToolCallMcpAppStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useChatComputerOutOfReach } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { quotedHostReference } from "@/lib/host/host-name";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { RaisedSurfaceCallControl } from "@/components/layout/voice/header-call-control";
import { SandboxFrame } from "@/components/sandbox/sandbox-frame";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { BlockFloatingToolbar } from "@/editor-core/nodes/shared/block-floating-toolbar";
import { ToolbarButton } from "@/editor-core/toolbar/toolbar-button";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { useOpenSavedFile } from "@/hooks/files/use-open-saved-file";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  SCROLL_MORE_BELOW_FADE_CLASS,
  useScrollMoreBelow,
} from "@/hooks/ui/use-scroll-more-below";
import { formatByteSize } from "@/lib/format-byte-size";
import {
  canDownloadToDevice,
  downloadBlobToDevice,
  saveBlobToDisk,
} from "@/lib/files/save-blob-to-disk";
import { toastSavedFile } from "@/lib/files/saved-file-toast";
import { useOpenLink } from "@/lib/links/open-link";
import type {
  SandboxAppRequestHandler,
  SandboxBridgeHost,
  SandboxDisplayMode,
  SandboxSize,
  SandboxStatus,
} from "@/lib/sandbox/bridge-host";
import {
  createMcpAppRequestHandler,
  type McpAppApprovalRequest,
  type McpAppBridgeHandlers,
  type McpAppDownload,
  type McpAppUnreachableReason,
} from "@/lib/sandbox/mcp-app-bridge";
import { mcpAppDownloadCopy } from "@/lib/sandbox/mcp-app-download-copy";
import { useMcpAppRpc } from "@/lib/sandbox/mcp-app-rpc";
import {
  claimFullscreen,
  holdFullscreenBlocker,
  isAppFullscreenBlocked,
  releaseFullscreen,
  yieldFullscreen,
  type FullscreenClaim,
} from "@/lib/sandbox/overlay-owner";
import type { SandboxPermission } from "@/lib/sandbox/sandbox-url";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import { insertAppMessageDraft } from "@/stores/composer/app-message-draft-store";
import { TouchActionsSheet } from "./touch-actions-sheet";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

export interface McpAppRowProps {
  readonly id: string;
  readonly app: ToolCallMcpAppStamp;
  /** The ordinary tool row: shown when the app cannot run here. */
  readonly fallback: ReactNode;
}

/** Until the app reports its own height. */
const INITIAL_APP_HEIGHT_PX = 160;
const MIN_APP_HEIGHT_PX = 40;
const MAX_APP_HEIGHT_PX = 4000;
/**
 * Phone Fit: on a phone an app sits in a box of this height whatever it
 * reports, and scrolls inside it; Expand gives it the screen. A fixed number
 * rather than a share of the viewport, so the soft keyboard opening does not
 * resize, and re-lay out, every app in the transcript.
 */
const PHONE_APP_HEIGHT_PX = 420;

/** The inline row's height: the app's own, or Phone Fit's fixed box. */
function inlineAppHeight(phone: boolean, reported: number): number {
  return phone ? PHONE_APP_HEIGHT_PX : reported;
}
/** A host call slower than this is shown as waking the agent session. */
const WAKING_AFTER_MS = 700;

/**
 * Chromium refuses camera, microphone and location to an opaque origin, so
 * only clipboard-write is passed on; the others fail closed.
 */
function grantedPermissions(
  app: ToolCallMcpAppStamp,
): readonly SandboxPermission[] {
  return app.permissions.filter(
    (permission): permission is "clipboard-write" =>
      permission === "clipboard-write",
  );
}

/**
 * Show the app in a shared sandbox frame below its label, with a border only
 * on request. Without chat scope, published transcripts show the tool row.
 */
export function McpAppRow(props: McpAppRowProps): ReactNode {
  const scope = useChatAttachmentScope();
  // Shown again, as the account now signed in, when that account changes.
  const account = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  if (scope === null) return props.fallback;
  return (
    <LiveMcpApp
      key={account}
      id={props.id}
      app={props.app}
      fallback={props.fallback}
      epicId={scope.epicId}
      chatId={scope.chatId}
      hostId={scope.servingHostId}
    />
  );
}

/** Handlers that forward to whatever the row rendered last. */
function latestHandlers(
  ref: RefObject<McpAppBridgeHandlers>,
): McpAppBridgeHandlers {
  return {
    beginHostCall: () => ref.current.beginHostCall(),
    onReachability: (reason) => ref.current.onReachability(reason),
    askApproval: (request) => ref.current.askApproval(request),
    insertDraft: (text) => ref.current.insertDraft(text),
    requestDisplayMode: (mode) => ref.current.requestDisplayMode(mode),
    confirmDownload: (downloads) => ref.current.confirmDownload(downloads),
    saveFile: (file) => ref.current.saveFile(file),
    openLink: (url) => ref.current.openLink(url),
  };
}

interface PendingApproval {
  readonly request: McpAppApprovalRequest;
  readonly settle: (approved: boolean) => void;
}

interface PendingDownload {
  readonly downloads: readonly McpAppDownload[];
  readonly settle: (confirmed: boolean) => void;
}

interface LiveMcpAppProps {
  readonly id: string;
  readonly app: ToolCallMcpAppStamp;
  readonly fallback: ReactNode;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

type SnapshotContent =
  | { readonly kind: "pending" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "text"; readonly text: string };

function snapshotContent(query: {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly data: EpicReadArtifactObjectResponse | undefined;
}): SnapshotContent {
  // A reconnect can fail after the immutable snapshot has already loaded.
  if (query.data?.kind === "text") {
    return { kind: "text", text: query.data.text };
  }
  if (query.isError) return { kind: "unavailable" };
  if (query.isPending || query.data?.kind === "downloading") {
    return { kind: "pending" };
  }
  return { kind: "unavailable" };
}

function LiveMcpApp(props: LiveMcpAppProps) {
  const { id, app, epicId, chatId, hostId } = props;
  const rpc = useMcpAppRpc();
  const openLink = useOpenLink();
  const fileSave = useFileSaveHost();
  const openSaved = useOpenSavedFile();
  const snapshot = snapshotContent(
    useArtifactObjectTextQuery(hostId, {
      epicId,
      sha256: app.snapshot.sha256,
    }),
  );

  const [displayMode, setDisplayMode] = useState<SandboxDisplayMode>("inline");
  const [height, setHeight] = useState(INITIAL_APP_HEIGHT_PX);
  const inlineHeight = inlineAppHeight(useIsMobileViewport(), height);
  const [generation, setGeneration] = useState(0);
  const [crashed, setCrashed] = useState(false);
  const [closed, setClosed] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [waking, setWaking] = useState(false);
  const [unreachable, setUnreachable] =
    useState<McpAppUnreachableReason | null>(null);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const [download, setDownload] = useState<PendingDownload | null>(null);

  const appRef = useRef<HTMLDivElement | null>(null);
  const exitRef = useRef<HTMLButtonElement | null>(null);
  const expandRef = useRef<HTMLButtonElement | null>(null);
  const approvalRef = useRef<HTMLDivElement | null>(null);
  const bridgeRef = useRef<SandboxBridgeHost | null>(null);
  const claimRef = useRef<FullscreenClaim | null>(null);
  const hostCallsRef = useRef({ count: 0, timer: 0 });
  // The open prompts, kept here as well as in state: they are settled from
  // outside React (a document going away, an unmount), synchronously.
  const promptsRef = useRef<{
    approval: PendingApproval | null;
    download: PendingDownload | null;
  }>({ approval: null, download: null });
  // One controller per frame document. Aborted when that document goes, so
  // none of its requests can act afterwards (`createMcpAppRequestHandler`).
  const documentRef = useRef(new AbortController());

  /**
   * The app's document is going (teardown, reload, crash, disposal): its
   * requests stop acting, and whatever it is waiting on is denied.
   */
  const invalidateDocument = (): void => {
    documentRef.current.abort();
    const { approval: openApproval, download: openDownload } =
      promptsRef.current;
    promptsRef.current = { approval: null, download: null };
    openApproval?.settle(false);
    openDownload?.settle(false);
    setApproval(null);
    setDownload(null);
  };

  const leaveFullscreen = (): void => {
    const claim = claimRef.current;
    claimRef.current = null;
    if (claim !== null) releaseFullscreen(claim);
    setDisplayMode("inline");
  };
  const enterFullscreen = (): boolean => {
    if (claimRef.current !== null) return true;
    const row = appRef.current?.closest("[data-message-id]") ?? null;
    // The LIST key, which for a long turn drawn as several items names the
    // part this app sits in rather than the turn's first row - the pin keeps
    // exactly that item mounted. A row outside the transcript list (a
    // subagent conversation) carries no list key and falls back to its id.
    const claim: FullscreenClaim = {
      kind: "app",
      // A yield has already released the claim; this only drops the mode.
      exit: () => {
        claimRef.current = null;
        setDisplayMode("inline");
      },
      pinnedRowKey:
        row?.getAttribute("data-row-key") ??
        row?.getAttribute("data-message-id") ??
        null,
    };
    if (!claimFullscreen(claim)) return false;
    claimRef.current = claim;
    setDisplayMode("fullscreen");
    return true;
  };
  /** The reader's Expand: takes the window's fullscreen from another app. */
  const expand = (): void => {
    if (enterFullscreen()) return;
    yieldFullscreen();
    enterFullscreen();
  };

  // Everything the app's requests reach, read at call time: the request
  // handler outlives renders (the frame takes it once per document).
  const handlers: McpAppBridgeHandlers = {
    beginHostCall: () => {
      const calls = hostCallsRef.current;
      calls.count += 1;
      if (calls.count === 1) {
        calls.timer = window.setTimeout(() => setWaking(true), WAKING_AFTER_MS);
      }
      let done = false;
      return () => {
        if (done) return;
        done = true;
        calls.count -= 1;
        if (calls.count > 0) return;
        window.clearTimeout(calls.timer);
        setWaking(false);
      };
    },
    onReachability: setUnreachable,
    askApproval: (request) =>
      new Promise((settle) => {
        // One question at a time: a second call while one waits is denied.
        if (promptsRef.current.approval !== null) {
          settle(false);
          return;
        }
        // No app goes fullscreen over the card while it is up.
        const release = holdFullscreenBlocker();
        const pending: PendingApproval = {
          request,
          settle: (approved) => {
            release();
            settle(approved);
          },
        };
        promptsRef.current = { ...promptsRef.current, approval: pending };
        setApproval(pending);
      }),
    insertDraft: (text) =>
      insertAppMessageDraft({ epicId, chatId }, app.server, text),
    requestDisplayMode: (mode) => {
      if (mode === "fullscreen") return enterFullscreen() ? mode : "inline";
      if (mode === "inline") leaveFullscreen();
      return mode ?? (claimRef.current === null ? "inline" : "fullscreen");
    },
    confirmDownload: (downloads) =>
      new Promise((settle) => {
        if (promptsRef.current.download !== null) {
          settle(false);
          return;
        }
        const release = holdFullscreenBlocker();
        const pending: PendingDownload = {
          downloads,
          settle: (confirmed) => {
            release();
            settle(confirmed);
          },
        };
        promptsRef.current = { ...promptsRef.current, download: pending };
        setDownload(pending);
      }),
    saveFile: async (file) => {
      const blob = new Blob([file.bytes], { type: file.mimeType });
      const saved = canDownloadToDevice(fileSave)
        ? await downloadBlobToDevice(blob, file.name, fileSave)
        : await saveBlobToDisk(blob, file.name, fileSave);
      if (saved === null) return;
      toastSavedFile(
        saved,
        openSaved.mutate,
        fileSave,
        canDownloadToDevice(fileSave) ? "save" : "share",
      );
    },
    openLink: (url) => void openLink(url, "markdown", null),
  };
  const handlersRef = useRef(handlers);
  useLayoutEffect(() => {
    handlersRef.current = handlers;
  });

  // Built per request, at request time, so every handler read is the latest
  // and the request is bound to the document that made it.
  const appRequests = useCallback<SandboxAppRequestHandler>(
    (method, params) =>
      createMcpAppRequestHandler(
        rpc,
        { epicId, chatId, blockId: id },
        latestHandlers(handlersRef),
        documentRef.current.signal,
      )(method, params),
    [rpc, epicId, chatId, id],
  );

  useFullscreenSurface(
    appRef,
    exitRef,
    expandRef,
    displayMode === "fullscreen",
  );

  // Full screen is a screen of its own, the phone's route for an app: the
  // shell's back gesture stands down while it is up, and the back button
  // (which asks a covering layer to dismiss with Escape, `useSystemBack`) or
  // Escape leaves it rather than moving the transcript behind it.
  useBlockingLayerClaim(displayMode === "fullscreen");
  const exitOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) leaveFullscreen();
  });
  useEffect(() => {
    if (displayMode !== "fullscreen") return;
    const onKeyDown = (event: KeyboardEvent): void => exitOnEscape(event);
    // The window's capture phase runs ahead of a tooltip's own Escape, which
    // would otherwise take the first press. Anything that does need Escape
    // while an app is fullscreen (a dialog, a confirm) has ended it already.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [displayMode]);

  // Unmounting ends the document's requests, answers whatever the app still
  // waits on, and gives up the window's fullscreen.
  useEffect(() => {
    const calls = hostCallsRef.current;
    const prompts = promptsRef;
    const documents = documentRef;
    return () => {
      window.clearTimeout(calls.timer);
      documents.current.abort();
      const open = prompts.current;
      prompts.current = { approval: null, download: null };
      open.approval?.settle(false);
      open.download?.settle(false);
      const claim = claimRef.current;
      if (claim !== null) releaseFullscreen(claim);
    };
  }, []);
  useEffect(() => {
    const approvalNode = approvalRef.current;
    if (approvalNode === null) return;
    announceChatTimelineReveal(approvalNode);
    approvalNode.scrollIntoView({ block: "nearest" });
  }, [approval]);

  const decideApproval = (approved: boolean): void => {
    const open = promptsRef.current.approval;
    // A card from a document that has since gone answers nothing.
    if (open === null || open !== approval) return;
    promptsRef.current = { ...promptsRef.current, approval: null };
    open.settle(approved);
    setApproval(null);
  };
  const decideDownload = (confirmed: boolean): void => {
    const open = promptsRef.current.download;
    if (open === null || open !== download) return;
    promptsRef.current = { ...promptsRef.current, download: null };
    open.settle(confirmed);
    setDownload(null);
  };

  const handleBridge = (bridge: SandboxBridgeHost | null): void => {
    bridgeRef.current = bridge;
    if (bridge === null) {
      invalidateDocument();
      return;
    }
    // A new document: its own controller, whatever came before it.
    documentRef.current.abort();
    documentRef.current = new AbortController();
    // Held by the bridge until the app says `initialized`.
    bridge.notify("ui/notifications/tool-input", { arguments: app.toolInput });
    bridge.notify("ui/notifications/tool-result", app.toolResult);
  };
  /** Ask the app to tear down (2 s grace), then run `after`. */
  const tearDown = (after: () => void): void => {
    invalidateDocument();
    leaveFullscreen();
    const bridge = bridgeRef.current;
    if (bridge === null) {
      after();
      return;
    }
    void bridge.teardown().then(after);
  };
  const reload = (): void => {
    tearDown(() => {
      setCrashed(false);
      setClosed(false);
      setHeight(INITIAL_APP_HEIGHT_PX);
      setGeneration((value) => value + 1);
    });
  };
  const handleSize = (size: SandboxSize): void => {
    if (size.height === null) return;
    setHeight(
      Math.min(MAX_APP_HEIGHT_PX, Math.max(MIN_APP_HEIGHT_PX, size.height)),
    );
  };
  const handleStatus = (status: SandboxStatus): void => {
    if (status === "disposed") {
      invalidateDocument();
      return;
    }
    if (status !== "crashed") return;
    invalidateDocument();
    leaveFullscreen();
    setCrashed(true);
  };

  const label = (
    <AppLabelLine server={app.server} tool={app.tool} waking={waking} />
  );
  if (snapshot.kind === "pending") {
    return (
      <AppFigure app={app}>
        {label}
        <Skeleton
          aria-hidden
          className="w-full opacity-60"
          style={{ height: inlineHeight }}
        />
      </AppFigure>
    );
  }
  // No snapshot to run (not on this host, failed, not HTML): the call reads
  // as the tool call it was.
  if (snapshot.kind === "unavailable") return props.fallback;
  const html = snapshot.text;
  const fullscreen = displayMode === "fullscreen";

  return (
    <AppFigure app={app}>
      {label}
      {unreachable === null ? null : (
        <UnreachableNotice server={app.server} reason={unreachable} />
      )}
      {closed || crashed ? (
        <AppStoppedNotice crashed={crashed} onShow={reload} />
      ) : (
        <div
          // Holds the row's place while the app is in the top layer.
          style={fullscreen ? { height: inlineHeight } : undefined}
        >
          <div
            ref={appRef}
            popover="manual"
            aria-label={`${app.server} app`}
            className={cn(
              // Shared toolbar visibility for the app surface.
              "tc-node-app relative inset-auto m-0 block h-auto w-full overflow-visible border-0 bg-transparent p-0 text-inherit",
              // The top layer escapes `#root`'s safe-area reservation, so the
              // surface restores all four insets itself.
              "open:fixed open:inset-0 open:flex open:size-full open:flex-col open:bg-background open:pt-safe-top open:pr-safe-right open:pb-safe-bottom open:pl-safe-left",
            )}
          >
            {fullscreen ? (
              <div className="flex shrink-0 items-center gap-2 border-b border-canvas-border/70 px-3 py-1.5">
                {label}
                <div className="ms-auto flex min-w-0 items-center gap-2">
                  <RaisedSurfaceCallControl />
                  <Button
                    ref={exitRef}
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={leaveFullscreen}
                  >
                    <Minimize2 aria-hidden />
                    Exit full screen
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <BlockFloatingToolbar label="App actions">
                  <ToolbarButton
                    ref={expandRef}
                    icon={<Maximize2 className="size-4" aria-hidden />}
                    label="Expand"
                    active={false}
                    onClick={expand}
                    className="tc-editor-toolbar-button"
                  />
                  <AppMoreMenu
                    showDetails={showDetails}
                    onToggleDetails={() => setShowDetails((value) => !value)}
                    onReload={reload}
                  />
                </BlockFloatingToolbar>
                <AppTouchActions
                  app={app}
                  showDetails={showDetails}
                  onExpand={expand}
                  onReload={reload}
                  onToggleDetails={() => setShowDetails((value) => !value)}
                />
              </>
            )}
            <div
              className={cn(
                fullscreen
                  ? "min-h-0 flex-1"
                  : // Rounded either way: a light-only app keeps its white
                    // canvas in dark mode, and a card's corners keep
                    // it from reading as a slab.
                    cn(
                      "overflow-hidden rounded-lg",
                      app.prefersBorder && "border border-canvas-border/60",
                    ),
              )}
            >
              <SandboxFrame
                key={generation}
                source={{ kind: "html", html }}
                kind="app"
                title={`${app.server} · ${app.tool}`}
                appName={app.server}
                // Apps run under their own CSP, built from `appCsp`.
                networkPolicy="https-only"
                appCsp={app.csp}
                permissions={grantedPermissions(app)}
                appRequests={appRequests}
                className=""
                height={fullscreen ? null : inlineHeight}
                onSize={handleSize}
                onStatus={handleStatus}
                onRequestTeardown={() => tearDown(() => setClosed(true))}
                displayMode={displayMode}
                pageNavigation={null}
                onBridge={handleBridge}
                ref={null}
              />
            </div>
          </div>
        </div>
      )}
      {approval === null ? null : (
        <AppApprovalCard
          ref={approvalRef}
          server={app.server}
          request={approval.request}
          onDecide={decideApproval}
        />
      )}
      {showDetails ? props.fallback : null}
      <AppDownloadConfirm
        server={app.server}
        downloads={download?.downloads ?? null}
        onDecide={decideDownload}
      />
    </AppFigure>
  );
}

/**
 * The fullscreen surface: a manual popover, because the top layer escapes the
 * transcript row's containment without moving the frame, which would reload
 * the app. The row keeps its inline height meanwhile, and its transcript row
 * stays mounted (`useFullscreenPinnedRowKeys`).
 *
 * Not a modal `<dialog>`: the same element holds the app inline, and the
 * confirms that end fullscreen open while it is still up, so the page around
 * it must not go inert. Focus is kept here instead: it moves to Exit on the
 * way in; Tab past either end, which lands on the page behind, is sent round
 * to the other end; and on the way out it comes back to the row's Expand (or
 * the app), unless the reader already went somewhere that needs them.
 */
function useFullscreenSurface(
  surfaceRef: RefObject<HTMLDivElement | null>,
  exitRef: RefObject<HTMLButtonElement | null>,
  expandRef: RefObject<HTMLButtonElement | null>,
  fullscreen: boolean,
): void {
  const shownRef = useRef(false);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null || fullscreen === shownRef.current) return;
    shownRef.current = fullscreen;
    if (fullscreen) {
      surface.showPopover();
      exitRef.current?.focus({ preventScroll: true });
      return;
    }
    surface.hidePopover();
    const active = document.activeElement;
    if (
      active === null ||
      active === document.body ||
      surface.contains(active)
    ) {
      const expand = expandRef.current;
      expand?.focus({ preventScroll: true });
      if (expand === null || document.activeElement !== expand) {
        surface.querySelector("iframe")?.focus({ preventScroll: true });
      }
    }
  }, [surfaceRef, exitRef, expandRef, fullscreen]);
  useEffect(() => {
    if (!fullscreen) return;
    const onFocusIn = (event: FocusEvent): void => {
      const surface = surfaceRef.current;
      const target = event.target;
      if (
        surface === null ||
        !(target instanceof Node) ||
        surface.contains(target) ||
        isAppFullscreenBlocked()
      ) {
        return;
      }
      const cameBack =
        (surface.compareDocumentPosition(target) &
          Node.DOCUMENT_POSITION_PRECEDING) !==
        0;
      // The title row's first control, which is a running call's when one is.
      const first = surface.querySelector<HTMLElement>("button:enabled");
      (cameBack
        ? (surface.querySelector("iframe") ?? exitRef.current)
        : (first ?? exitRef.current)
      )?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [surfaceRef, exitRef, fullscreen]);
}

function AppFigure(props: {
  readonly app: ToolCallMcpAppStamp;
  readonly children: ReactNode;
}) {
  return (
    <figure
      aria-label={`App: ${props.app.server} · ${props.app.tool}`}
      data-testid="mcp-app-row"
      data-find-skip=""
      data-quote-exclude=""
      className="m-0 flex flex-col gap-1"
    >
      {props.children}
    </figure>
  );
}

/**
 * Show the server alongside the tool or the waking status. A
 * long server name truncates rather than push the tool out of the row; the
 * whole `server · tool` is the tooltip.
 */
function AppLabelLine(props: {
  readonly server: string;
  readonly tool: string;
  readonly waking: boolean;
}) {
  return (
    <TooltipWrapper
      label={`${props.server} · ${props.tool}`}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <div className="flex min-w-0 items-center gap-2 p-1 text-ui-sm text-muted-foreground">
        <AppWindow
          className="size-3.5 shrink-0 text-[var(--term-ansi-magenta)]"
          aria-hidden
        />
        <span
          dir="auto"
          className="min-w-0 truncate font-medium text-foreground/85"
        >
          {props.server}
        </span>
        <span aria-hidden className="shrink-0 opacity-40">
          ·
        </span>
        {props.waking ? (
          <span
            role="status"
            className="flex min-w-0 items-center gap-1.5"
            data-testid="mcp-app-waking"
          >
            <span className="truncate">Waking the agent session</span>
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </span>
        ) : (
          <span dir="auto" className="min-w-0 truncate font-mono text-code-sm">
            {props.tool}
          </span>
        )}
      </div>
    </TooltipWrapper>
  );
}

/** The hover bar's actions, for a coarse pointer. */
function AppTouchActions(props: {
  readonly app: ToolCallMcpAppStamp;
  readonly showDetails: boolean;
  readonly onExpand: () => void;
  readonly onReload: () => void;
  readonly onToggleDetails: () => void;
}) {
  return (
    <TouchActionsSheet
      triggerLabel="App actions"
      icon={
        <AppWindow
          className="size-4 shrink-0 text-[var(--term-ansi-magenta)]"
          aria-hidden
        />
      }
      title={props.app.server}
      description={props.app.tool}
      testId="app-actions-sheet"
      actions={[
        {
          icon: <Maximize2 aria-hidden />,
          label: "Open full screen",
          disabled: false,
          onSelect: props.onExpand,
          navigates: true,
        },
        {
          icon: <RotateCw aria-hidden />,
          label: "Reload app",
          disabled: false,
          onSelect: props.onReload,
          navigates: false,
        },
        {
          icon: <Code2 aria-hidden />,
          label: props.showDetails
            ? "Hide original tool call"
            : "Show original tool call",
          disabled: false,
          onSelect: props.onToggleDetails,
          navigates: false,
        },
      ]}
    />
  );
}

function AppMoreMenu(props: {
  readonly showDetails: boolean;
  readonly onToggleDetails: () => void;
  readonly onReload: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolbarButton
          icon={<MoreHorizontal className="size-4" aria-hidden />}
          label="More app actions"
          active={false}
          className="tc-editor-toolbar-button"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={props.onReload}>
          <RotateCw className="size-3.5" aria-hidden />
          Reload app
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={props.onToggleDetails}>
          <Code2 className="size-3.5" aria-hidden />
          {props.showDetails
            ? "Hide original tool call"
            : "Show original tool call"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const UNREACHABLE_COPY: Record<
  McpAppUnreachableReason,
  (
    server: string,
    noun: string,
  ) => { readonly title: string; readonly detail: string }
> = {
  offline: (server) => ({
    title: `This app can't reach ${server} right now`,
    detail:
      "The agent session is on a host that is offline. The app still shows its last result.",
  }),
  "not-owner": (_server, noun) => ({
    title: `Only the ${noun}'s owner can use this app`,
    detail: "The app still shows its last result.",
  }),
  "session-changed": () => ({
    title: "This app's agent session has ended",
    detail:
      "The agent started a new session after this app ran. The app still shows its last result.",
  }),
  unsupported: () => ({
    title: "This app can't run tools here",
    detail:
      "The agent or its host does not serve apps. The app still shows its last result.",
  }),
};

function UnreachableNotice(props: {
  readonly server: string;
  readonly reason: McpAppUnreachableReason;
}) {
  const chatKind = useTileChatTitleKind();
  const copy = UNREACHABLE_COPY[props.reason](props.server, chatNoun(chatKind));
  const scope = useChatAttachmentScope();
  const blocked = useRelayBlockedFor(scope?.hostId ?? null);
  const detail =
    blocked && props.reason === "offline"
      ? "The app still shows its last result."
      : copy.detail;
  const onComputer =
    useChatComputerOutOfReach() &&
    scope?.hostId !== POOL_HOST_ID &&
    props.reason === "offline";
  return (
    <div
      role="status"
      data-testid="mcp-app-unreachable"
      className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm"
    >
      <AlertTriangle
        className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-warning-foreground">{copy.title}</div>
        <div className="text-foreground/90">
          {onComputer ? <AppSessionOnComputerDetail /> : detail}
        </div>
      </div>
    </div>
  );
}

/**
 * The offline detail while the chat's computer is known to be unreachable: the
 * app's session is on it, so the notice names it, as a file-change row does.
 */
function AppSessionOnComputerDetail(): ReactNode {
  const { hostLabel } = useHostReachability(useTabHostId());
  return (
    <>
      This app's session is on {quotedHostReference(hostLabel, false)}, which is
      currently unreachable. The app still shows its last result.
    </>
  );
}

function AppStoppedNotice(props: {
  readonly crashed: boolean;
  readonly onShow: () => void;
}) {
  return (
    <div
      role="status"
      className="flex w-full items-center gap-2.5 rounded-md border border-canvas-border/40 bg-foreground/5 px-3 py-2 text-ui-sm"
    >
      <AppWindow
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="min-w-0 flex-1 text-muted-foreground">
        {props.crashed ? "This app stopped responding." : "This app closed."}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={props.onShow}>
        {props.crashed ? "Reload" : "Show app"}
      </Button>
    </div>
  );
}

/** The exact arguments as indented JSON: every key, id and nested value. */
function argumentsText(args: JsonObject): string {
  return JSON.stringify(args, null, 2);
}

/**
 * The app asked to run a tool the chat's permission mode
 * wants approved. The same card as the composer's pending approvals, plus
 * what is being approved in full: the host's title for the call, the exact
 * tool, and every argument the host returned, never cut. The summary line is
 * a convenience only; the arguments block is what the reader approves.
 */
function AppApprovalCard(props: {
  readonly ref: Ref<HTMLDivElement>;
  readonly server: string;
  readonly request: McpAppApprovalRequest;
  readonly onDecide: (approved: boolean) => void;
}) {
  const { ref, server, request, onDecide } = props;
  const summary = deriveToolInputSummary(request.tool, request.args);
  const title = request.title.trim();
  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Approve ${request.tool} for the ${server} app`}
      data-testid="mcp-app-approval"
      className="@container flex min-w-0 flex-col gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2.5 text-ui-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ShieldAlert
          className="size-3.5 shrink-0 text-warning-foreground"
          aria-hidden
        />
        <span className="select-none font-medium uppercase text-overline text-warning-foreground">
          Approval needed
        </span>
        <TooltipWrapper
          label={`The ${server} app wants to run a tool`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            · the {server} app wants to run a tool
          </span>
        </TooltipWrapper>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span
          data-testid="mcp-app-approval-tool"
          className="font-mono text-code-sm break-all text-foreground/80"
        >
          {server} · {request.tool}
        </span>
        {title.length === 0 || title === request.tool ? null : (
          <span
            data-testid="mcp-app-approval-title"
            className="min-w-0 break-words text-foreground"
          >
            {title}
          </span>
        )}
        {summary === null ? null : (
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {summary}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-ui-xs font-medium text-muted-foreground">
          Arguments
        </span>
        <pre
          data-testid="mcp-app-approval-args"
          aria-label="Arguments"
          // Bounded and scrollable, never cut: the whole value is here.
          className="m-0 max-h-48 overflow-auto rounded-md border border-border/50 bg-foreground/3 px-2.5 py-2 font-mono text-code-sm break-all whitespace-pre-wrap text-foreground"
        >
          {argumentsText(request.args)}
        </pre>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          className={REQUEST_TARGET}
          variant="outline"
          onClick={() => onDecide(false)}
        >
          <X className="size-3.5" aria-hidden />
          Deny
        </Button>
        <Button
          type="button"
          size="sm"
          className={REQUEST_TARGET}
          onClick={() => onDecide(true)}
        >
          <Check className="size-3.5" aria-hidden />
          Approve
        </Button>
      </div>
    </div>
  );
}

/**
 * The size line for a download: bytes we hold for an embedded file; for a
 * link, only what the app claims, said as such.
 */
function downloadSize(download: McpAppDownload): string {
  if (download.kind === "file")
    return formatByteSize(download.bytes.byteLength);
  return download.size === null
    ? "Size unknown"
    : `${formatByteSize(download.size)}, as reported by the app`;
}

/**
 * `ui/download-file` always asks. An embedded file shows its name and the
 * size of the bytes in hand. A link shows the full address it will open -
 * the name and size are the app's own words, so they never stand in for it.
 */
function AppDownloadConfirm(props: {
  readonly server: string;
  readonly downloads: readonly McpAppDownload[] | null;
  readonly onDecide: (confirmed: boolean) => void;
}) {
  const { downloads, onDecide } = props;
  const links = (downloads ?? []).filter((item) => item.kind === "link");
  const copy = mcpAppDownloadCopy(
    props.server,
    (downloads ?? []).length - links.length,
    links.length,
  );
  const [list, setList] = useState<HTMLUListElement | null>(null);
  const moreBelow = useScrollMoreBelow(list);
  return (
    <Dialog
      open={downloads !== null}
      onOpenChange={(open) => {
        if (!open) onDecide(false);
      }}
    >
      <DialogContent
        layout="banded"
        className="flex max-h-[calc(var(--spacing-safe-dvh)-2rem)] w-full min-w-0 flex-col overflow-hidden sm:max-w-md"
        showCloseButton={false}
      >
        <DialogHeader className="shrink-0 space-y-1">
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription className="break-words">
            {copy.description}
          </DialogDescription>
        </DialogHeader>
        <ul
          ref={setList}
          data-testid="mcp-app-download-list"
          data-more-below={moreBelow}
          className={cn(
            "m-0 flex max-h-[40svh] min-h-0 list-none flex-col gap-2 overflow-y-auto px-5 py-3 text-ui-sm",
            moreBelow && SCROLL_MORE_BELOW_FADE_CLASS,
          )}
        >
          {(downloads ?? []).map((item) => (
            <li
              key={`${item.kind}:${item.name}:${item.kind === "file" ? item.bytes.byteLength : item.url}`}
              data-testid="mcp-app-download-item"
              className="flex min-w-0 flex-col gap-0.5"
            >
              {item.kind === "link" ? (
                <span
                  data-testid="mcp-app-download-url"
                  className="font-mono break-all text-foreground"
                >
                  {item.url}
                </span>
              ) : null}
              <span
                className={cn(
                  "break-all",
                  item.kind === "link"
                    ? "text-ui-xs text-muted-foreground"
                    : "font-mono text-foreground",
                )}
              >
                {item.kind === "link" ? `Named “${item.name}”` : item.name}
              </span>
              <span className="text-ui-xs text-muted-foreground">
                {downloadSize(item)}
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onDecide(false)}
          >
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={() => onDecide(true)}>
            {copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
