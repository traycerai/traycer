import { v4 as uuidv4 } from "uuid";
import { displayTitle } from "@/lib/display-title";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { QueryClient } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  artifactLinkPathRootAgnostic,
  deriveArtifactPathLayoutRootAgnostic,
  EPIC_ARTIFACT_INDEX_FILENAME,
} from "@traycer/protocol/common/artifact-path";
import {
  candidateWorkspaceFileRefsForAbsoluteLinkPath,
  candidateWorkspaceFileRefsForRelativeLinkPath,
  workspaceFileRefFromAbsoluteFilePath,
  workspaceFileRefFromLinkPath,
} from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import { isAbsolutePath, joinPath } from "@/lib/path/cross-platform-path";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { fetchResolveArtifactByPath } from "@/lib/host/resolve-artifact-by-path";
import {
  resolveIndexArtifactPath,
  type IndexArtifactPathRead,
  type IndexArtifactPathSource,
} from "@/lib/host/resolve-index-artifact-path";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import {
  beginPagedLinkClick,
  isPagedLinkTask,
  linkNamesOtherTask,
  linkSessionEnded,
  linkTaskStarting,
} from "@/lib/links/paged-link-click";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { projectedArtifactForLinkPath } from "@/lib/artifacts/projected-artifact-for-link";
import { fetchWorkspaceFileExists } from "@/lib/host/probe-workspace-file-exists";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { setWorkspaceFileRevealTarget } from "@/stores/epics/canvas/workspace-file-reveal-store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type {
  EpicCanvasTileRef,
  WorkspaceFileRef,
} from "@/stores/epics/canvas/types";

/**
 * Every link this policy opens is a single-click on rendered markdown, so it
 * carries the `single` gesture and no explicit placement - the tile-placement
 * setting decides tab-vs-split, and dedupe focuses an already-open instance.
 * Modifiers stay `null`: the markdown anchor hands the policy a
 * link, not the mouse event.
 */
function chatLinkOpenIntent(
  tabId: string,
  node: EpicCanvasTileRef,
): TileOpenIntent {
  return {
    node,
    target: { tabId },
    gesture: "single",
    modifiers: null,
    placement: null,
    dedupe: true,
    source: "direct_ui",
  };
}

/**
 * Static dependencies the chat link policy closes over, all sourced from React
 * hooks (host ids, the open epic id, the canvas opener, the query client, …) and
 * passed straight through. They never change within a single click, so the
 * builder captures them once.
 */
export interface ChatLinkPolicyDeps {
  /** The chat tab whose group a file link opens its new tab into. */
  readonly tabId: string;
  /** Host the chat is bound to; file tabs are stamped with it for life. */
  readonly hostId: string | null;
  /** The chat's working directories, used to resolve a link path to a file. */
  readonly workspaceRoots: ReadonlyArray<string>;
  /** Host the artifact RPC + tile open are stamped with. */
  readonly activeHostId: string | null;
  /** The currently-open epic id; same-epic links preview, others navigate. */
  readonly openEpicId: string;
  readonly epicHandle: OpenEpicStoreHandle;
  readonly queryClient: QueryClient;
  /**
   * Client for the ARTIFACT-resolve RPC, bound to `activeHostId` and used to
   * stamp the resolved artifact tile with that same host.
   */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly indexPathSource?: IndexArtifactPathSource | null;
  /**
   * Client for a RELATIVE plain-file link's existence probes, bound to
   * `hostId` (the chat tab's OWN host). `hostId` only scopes the query KEY;
   * `client.request(...)` always sends over whatever connection the client
   * itself is bound to, so the tab must pass a client for its own host.
   * `null` while the tab-scoped client hasn't resolved yet - a relative-link
   * click fails fast (the existing failure toast) rather than falling back to
   * `client`.
   */
  readonly workspaceClient: HostClient<HostRpcRegistry> | null;
  /**
   * The chat's computer is unreachable. Workspace previews keep that
   * computer's address, and the open task can still have its own serving peer.
   */
  readonly computerOutOfReach: boolean;
  readonly navigate: UseNavigateResult<string>;
  /**
   * The one tile-open seam (C1). The policy stays pure - the provider hands
   * in `useEpicTileNavigation().openTile` - and every link open here is a
   * single-click gesture, so the placement setting decides where it lands.
   */
  readonly openTile: (
    intent: TileOpenIntent,
    provenance: NestedFocusProvenance,
  ) => void;
  /**
   * Only finds what a click opens ({@link peekChatLinkTile}): `openTile` is
   * told the tile, no line is asked of it, and no other task is opened.
   */
  readonly peek: boolean;
}

/**
 * The cancellation lifecycle, OWNED by the component (refs + an unmount effect)
 * and threaded in at click time — not at build time — so the builder stays a
 * pure function with no hooks and React's "no refs during render" rule is never
 * tripped (reading `.current` happens inside the click handler that supplies
 * this).
 *
 * - `isDisposed` reports whether the owning chat tab has unmounted, so the
 *   deferred opens (the resolve `.then` and the projection waiter's
 *   `onUnavailable`) drop rather than acting on a torn-down tab.
 * - `getPendingProjectedOpenCancel` / `setPendingProjectedOpenCancel` read and
 *   write the single cancel handle for a projection wait or indexed lookup.
 * - `beginClick` / `isCurrent` back a monotonic supersession token (a ref-held
 *   counter in the component): each click bumps the token, and a deferred
 *   resolve checks `isCurrent` so a slow earlier RPC that settles AFTER a newer
 *   click drops instead of opening/navigating over the latest click.
 */
export interface ChatLinkLifecycle {
  readonly isDisposed: () => boolean;
  readonly getPendingProjectedOpenCancel: () => (() => void) | null;
  readonly setPendingProjectedOpenCancel: (cancel: (() => void) | null) => void;
  /** Bumps the supersession token for a fresh click and returns it. */
  readonly beginClick: () => number;
  /** Whether `token` is still the latest click (not yet superseded). */
  readonly isCurrent: (token: number) => boolean;
  readonly isWorkspaceBindingCurrent?: () => boolean;
  /** Reports an async artifact resolve/fallback that produced no open. */
  readonly onAsyncFailure: () => void;
  /** The task has yet to confirm a source of artifact records. */
  readonly onArtifactLoading?: () => void;
  /** A required file was absent from every candidate, with no read errors. */
  readonly onFileMissing?: () => void;
}

/** Synchronous boolean handler markdown anchors call for a file-shaped link. */
export type ChatLinkHandler = (
  link: MarkdownFileLink,
  lifecycle: ChatLinkLifecycle,
) => boolean;

function indexSourceForLinkEpic(
  deps: ChatLinkPolicyDeps,
  artifactEpicId: string | null,
): IndexArtifactPathSource | null {
  return artifactEpicId === deps.openEpicId
    ? (deps.indexPathSource ?? null)
    : null;
}

/**
 * Whether a link clicked now ends at the loading message: the task has yet to
 * show which artifacts it has, and the link names one of them. On a paged task
 * the same goes for every link but one to another task's artifact, because no
 * click there has a confirmed index to stand on yet.
 */
export function linkAwaitingRecords(
  handle: OpenEpicStoreHandle,
  targetEpicId: string | null,
): boolean {
  return (
    linkTaskStarting(handle) &&
    (targetEpicId === handle.epicId ||
      (targetEpicId === null && isPagedLinkTask(handle)))
  );
}

/**
 * A click as its route runs it. Each open goes through `open` and each report
 * through the lifecycle; on a paged task both are the click's one ending
 * (`PagedLinkClick`). A whole-list task's click follows the session that
 * replaces its own.
 */
export interface ChatLinkClick extends ChatLinkLifecycle {
  readonly token: number;
  /**
   * Whether the task had yet to show which artifacts it has at the press. A
   * path the click finds to be one of them then ends at the loading message,
   * as a link naming it outright does, whatever the task has confirmed since.
   */
  readonly madeAtStart: boolean;
  /** Whether a paged task's click has yet to end. */
  readonly isLive: () => boolean;
  /** Holds a paged task's click to its standing, whatever its link names. */
  readonly requiresStanding: () => void;
  /** Holds a paged task's click to `condition` as well. */
  readonly requires: (condition: () => boolean) => void;
  readonly open: (openLink: () => void) => void;
}

/** Silently ends the click before this one. */
function supersedeLastClick(owner: ChatLinkLifecycle): number {
  const token = owner.beginClick();
  owner.getPendingProjectedOpenCancel()?.();
  owner.setPendingProjectedOpenCancel(null);
  return token;
}

/** Begins a click, silently ending the one before it. */
export function beginLinkClick(
  deps: Pick<ChatLinkPolicyDeps, "epicHandle" | "indexPathSource">,
  owner: ChatLinkLifecycle,
  path: string,
): ChatLinkClick {
  const token = supersedeLastClick(owner);
  const madeAtStart = linkTaskStarting(deps.epicHandle);
  if (!isPagedLinkTask(deps.epicHandle)) {
    return {
      ...owner,
      token,
      madeAtStart,
      isLive: () => true,
      requiresStanding: () => undefined,
      requires: () => undefined,
      open: (openLink) => openLink(),
    };
  }
  const { signal, requiresStanding, requires, settle, drop } =
    beginPagedLinkClick({
      handle: deps.epicHandle,
      session: deps.indexPathSource?.session ?? null,
      namesOtherTask: linkNamesOtherTask(deps.epicHandle.epicId, path),
      reportFailure: owner.onAsyncFailure,
    });
  const isLive = (): boolean => !signal.aborted;
  let cancelLookup: (() => void) | null = null;
  if (isLive()) {
    owner.setPendingProjectedOpenCancel(drop);
    signal.addEventListener(
      "abort",
      () => {
        if (owner.getPendingProjectedOpenCancel() === drop)
          owner.setPendingProjectedOpenCancel(null);
        cancelLookup?.();
      },
      { once: true },
    );
  }
  const { onArtifactLoading, onFileMissing } = owner;
  return {
    ...owner,
    token,
    madeAtStart,
    isLive,
    requiresStanding,
    requires,
    open: settle,
    isCurrent: (asked) => isLive() && owner.isCurrent(asked),
    getPendingProjectedOpenCancel: () => cancelLookup,
    setPendingProjectedOpenCancel: (cancel) => {
      cancelLookup = cancel;
    },
    onAsyncFailure: () => settle(owner.onAsyncFailure),
    onArtifactLoading: onArtifactLoading && (() => settle(onArtifactLoading)),
    onFileMissing: onFileMissing && (() => settle(onFileMissing)),
  };
}

/**
 * Builds the file-link handler that markdown anchors in chat call when a link
 * points at a file. Two link shapes flow through the handler:
 *
 * - **Artifact file and folder links** under `…/epics/<epicId>/artifacts/` resolve
 *   via the read-only `epic.resolveArtifactByPath` RPC (against the
 *   ACTIVE/default host, matching sidebar artifact opens) to a stable
 *   `{ artifactId, kind }`, then open the artifact tile: a replaceable PREVIEW
 *   when the link targets the currently-open epic, or a focus-navigate to the
 *   target epic when it points elsewhere. Only a confirmed miss can fall
 *   back to a file. Offline, the open task's projection can confirm a hit
 *   but cannot establish that a file is safe to preview.
 * - **Plain file links** resolve against the chat's working directories and
 *   open as a replaceable workspace-file preview tab, stamped with the chat's
 *   own `hostId` for life. An ABSOLUTE path belonging to no bound root is still
 *   opened, by treating its own directory as the workspace root (the deliberate
 *   "open any agent-emitted file" capability). Directories are left unhandled
 *   because `openExternalLink` is web-only.
 *
 * The RPC is async but the handler is synchronous: for an artifact-shaped path
 * we kick off the resolve fire-and-forget and return `true` immediately (the
 * click is handled), opening/navigating once it settles. A `:line` target only
 * applies to normal files: the file branch records it on the (tab, content-id)-
 * keyed reveal channel right before opening, so the tile scrolls to and
 * highlights the line; artifact links ignore it.
 */
export function buildChatLinkPolicy(deps: ChatLinkPolicyDeps): ChatLinkHandler {
  return (link, owner) => {
    const artifactEpicId = artifactEpicIdFromLinkPath(link.path);
    if (link.isDirectory && artifactEpicId === null) return false;

    const source = indexSourceForLinkEpic(deps, deps.openEpicId);
    if (
      source === null &&
      linkAwaitingRecords(deps.epicHandle, artifactEpicId)
    ) {
      supersedeLastClick(owner);
      owner.onArtifactLoading?.();
      return true;
    }
    // Supersession (latest-click-wins): the click begins BEFORE branching, so
    // ANY newer click — plain file or cross-epic, not just a same-epic settle
    // — abandons a prior wait instead of letting it open the prior link over
    // this one.
    const lifecycle = beginLinkClick(deps, owner, link.path);
    const clickToken = lifecycle.token;
    if (!lifecycle.isLive()) return true;
    const requiresWorkspace = captureClickWorkspace(deps, lifecycle);

    if (source !== null && artifactEpicId === deps.openEpicId) {
      void openIndexedChatArtifact(deps, lifecycle, {
        path: link.path,
        source,
        clickToken,
        onNotFound: null,
      });
      return true;
    }
    if (deps.client === null) {
      lifecycle.onAsyncFailure();
      return true;
    }
    if (artifactEpicId !== null) {
      resolveAndOpenArtifactLink(deps, lifecycle, {
        artifactEpicId,
        filePath: link.path,
        clickToken,
        onMiss: () => {
          // The path is read in this chat's own folders from here, where it
          // can lead back into this task's artifacts.
          lifecycle.requiresStanding();
          requiresWorkspace();
          openAfterArtifactMiss(deps, lifecycle, link, clickToken);
        },
      });
      return true;
    }

    requiresWorkspace();
    if (deps.computerOutOfReach) {
      if (!openWorkspaceFileUnprobed(deps, lifecycle, link, clickToken)) {
        lifecycle.onAsyncFailure();
      }
      return true;
    }

    // A relative path is ambiguous across the chat's bound roots (they may
    // be unrelated sibling worktrees on disk), so it needs an existence
    // probe per candidate root - claim the click and resolve asynchronously.
    // An absolute path keeps the existing synchronous longest-prefix-match
    // resolution (deterministic, no probing needed).
    if (!isAbsolutePath(link.path)) {
      void resolveAndOpenRelativeWorkspaceFile(deps, lifecycle, link, {
        clickToken,
      });
      return true;
    }

    void resolveAndOpenAbsoluteWorkspaceFile(deps, lifecycle, link, {
      clickToken,
    });
    return true;
  };
}

/**
 * Finds the tile a click on `link` opens here, without opening it, by running
 * the click's own policy. `found` gets `null` where a click opens no tile of
 * this task. Returns the cancel, after which `found` is not called.
 */
export function peekChatLinkTile(
  deps: ChatLinkPolicyDeps,
  link: MarkdownFileLink,
  found: (tile: EpicCanvasTileRef | null) => void,
): () => void {
  let cancelled = false;
  let cancelProjectionWait: (() => void) | null = null;
  const settle = (tile: EpicCanvasTileRef | null): void => {
    if (!cancelled) found(tile);
  };
  const policy = buildChatLinkPolicy({
    ...deps,
    peek: true,
    openTile: ({ node }) => settle(node),
  });
  const handled = policy(link, {
    isDisposed: () => cancelled,
    getPendingProjectedOpenCancel: () => cancelProjectionWait,
    setPendingProjectedOpenCancel: (cancel) => {
      cancelProjectionWait = cancel;
    },
    beginClick: () => 0,
    isCurrent: () => true,
    onAsyncFailure: () => settle(null),
    onArtifactLoading: () => settle(null),
  });
  if (!handled) settle(null);
  return () => {
    cancelled = true;
    cancelProjectionWait?.();
  };
}

interface ArtifactLinkTarget {
  readonly artifactEpicId: string;
  readonly resolveHostId: string;
  readonly clickToken: number;
}

interface ResolvedArtifactOpen {
  readonly artifact: ResolveArtifactByPathResult;
  readonly target: ArtifactLinkTarget;
}

/** Same-task hits wait for projection. A timeout cannot turn a hit into a miss. */
export function openResolvedArtifact(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  resolved: ResolvedArtifactOpen,
): void {
  const { artifact, target } = resolved;
  const { artifactEpicId, resolveHostId } = target;
  if (artifactEpicId === deps.openEpicId) {
    // The session may have ended while the path was resolved. One that
    // replaced a whole list in place still opens the artifact.
    const mounted =
      getOpenEpicRegistry().peek(artifactEpicId) ?? deps.epicHandle;
    if (linkSessionEnded(mounted.store.getState())) {
      lifecycle.onAsyncFailure();
      return;
    }
    const reportUnopened = (timedOut: boolean): void => {
      if (lifecycle.isDisposed() || !lifecycle.isCurrent(target.clickToken))
        return;
      lifecycle.setPendingProjectedOpenCancel(null);
      const handle =
        getOpenEpicRegistry().peek(artifactEpicId) ?? deps.epicHandle;
      if (
        timedOut &&
        !projectionDisplaysArtifactRecords(handle.store.getState())
      ) {
        lifecycle.onArtifactLoading?.();
      } else {
        lifecycle.onAsyncFailure();
      }
    };
    // Same epic: open a replaceable PREVIEW tile stamped with the active
    // host. Route through the projection waiter (passing the PREVIEW
    // opener) so an artifact not yet projected opens as soon as it
    // lands, and the tile name comes from the loaded projection. Any prior
    // wait was already silently cancelled at click time (supersession at
    // the top of the handler); retain the new handle so a later superseding
    // click or an unmount can tear down the subscribe + 30s timeout.
    lifecycle.setPendingProjectedOpenCancel(
      openProjectedSidebarNodeInTabWhenAvailable({
        epicHandle: deps.epicHandle,
        nodeId: artifact.artifactId,
        fallbackHostId: resolveHostId,
        openNode: (node) => {
          lifecycle.open(() =>
            deps.openTile(chatLinkOpenIntent(deps.tabId, node), "user"),
          );
        },
        onBeforeOpen: null,
        onOpened: () => {
          lifecycle.setPendingProjectedOpenCancel(null);
        },
        onUnavailable: () => reportUnopened(false),
        onTimeout: () => reportUnopened(true),
        onCleanup: null,
      }),
    );
    return;
  }
  if (deps.peek) {
    lifecycle.onAsyncFailure();
    return;
  }
  // Cross epic: navigate + focus the artifact via the existing route-sync
  // auto-open. A FRESH `focusedAt` per click ensures re-clicking after
  // closing the tab re-opens it (the auto-open effect dedups on
  // `epicId|focusArtifactId|focusedAt`).
  lifecycle.open(() =>
    navigateToTabIntent(
      deps.navigate,
      openOrFocusEpicIntent({
        epicId: artifactEpicId,
        focus: {
          focusArtifactId: artifact.artifactId,
          focusAgentPublicId: undefined,
          focusedAt: Date.now(),
          focusThreadId: undefined,
          migrationSource: undefined,
        },
      }),
      undefined,
    ),
  );
}

interface IndexedArtifactLinkTarget {
  readonly path: string;
  readonly source: IndexArtifactPathSource;
  readonly clickToken: number;
}

export async function readIndexedLinkDestination(
  deps: Pick<ChatLinkPolicyDeps, "queryClient" | "openEpicId">,
  lifecycle: ChatLinkClick,
  target: IndexedArtifactLinkTarget,
): Promise<IndexArtifactPathRead> {
  const { path, source, clickToken } = target;
  if (lifecycle.isDisposed() || !lifecycle.isCurrent(clickToken))
    return { kind: "superseded" };
  const logicalPath = artifactLinkPathRootAgnostic(path, null);
  if (
    source.session.epicId !== deps.openEpicId ||
    logicalPath?.epicId !== deps.openEpicId
  )
    return { kind: "unavailable" };

  const request = new AbortController();
  const cancel = (): void => request.abort();
  lifecycle.setPendingProjectedOpenCancel(cancel);
  try {
    const result = await resolveIndexArtifactPath(
      deps.queryClient,
      source,
      logicalPath.segments.join("/"),
      request.signal,
    );
    if (result.kind === "answer") lifecycle.requires(result.isCurrent);
    return lifecycle.isDisposed() || !lifecycle.isCurrent(clickToken)
      ? { kind: "superseded" }
      : result;
  } finally {
    if (lifecycle.getPendingProjectedOpenCancel() === cancel)
      lifecycle.setPendingProjectedOpenCancel(null);
  }
}

/** Opens the artifact the index names at a path, asked once. */
async function openIndexedChatArtifact(
  deps: Pick<
    ChatLinkPolicyDeps,
    "queryClient" | "openEpicId" | "openTile" | "tabId"
  >,
  lifecycle: ChatLinkClick,
  target: IndexedArtifactLinkTarget & {
    readonly onNotFound: (() => void) | null;
  },
): Promise<void> {
  const result = await readIndexedLinkDestination(deps, lifecycle, target);
  if (lifecycle.isDisposed() || !lifecycle.isCurrent(target.clickToken)) return;
  if (result.kind !== "answer") {
    lifecycle.onAsyncFailure();
    return;
  }
  if (result.path.result === "artifact") {
    openIndexedLinkArtifact(deps, lifecycle, result.path, result.hostId);
    return;
  }
  if (result.path.result === "notFound" && target.onNotFound !== null) {
    target.onNotFound();
    return;
  }
  lifecycle.onAsyncFailure();
}

export function openIndexedLinkArtifact(
  deps: Pick<ChatLinkPolicyDeps, "openTile" | "tabId">,
  lifecycle: ChatLinkClick,
  artifact: Extract<EpicIndexResolvedPath, { result: "artifact" }>,
  hostId: string,
): void {
  const { artifactId, artifactKind, title } = artifact;
  lifecycle.open(() =>
    deps.openTile(
      chatLinkOpenIntent(deps.tabId, {
        id: artifactId,
        instanceId: uuidv4(),
        type: artifactKind,
        name: displayTitle(title, artifactKind),
        hostId,
      }),
      "user",
    ),
  );
}

/** A workspace probe can discover an artifact path just as a direct link can. */
function resolveAndOpenArtifactLink(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: {
    readonly filePath: string;
    readonly artifactEpicId: string;
    readonly clickToken: number;
    readonly onMiss: () => void;
  },
): void {
  const { artifactEpicId, filePath, clickToken, onMiss } = link;
  const resolveHostId = deps.activeHostId;
  if (
    resolveHostId === null ||
    (artifactEpicId === deps.epicHandle.epicId &&
      linkSessionEnded(deps.epicHandle.store.getState()))
  ) {
    lifecycle.onAsyncFailure();
    return;
  }
  const target = { artifactEpicId, resolveHostId, clickToken };
  if (deps.computerOutOfReach) {
    const artifact =
      artifactEpicId === deps.openEpicId &&
      artifactEpicId === deps.epicHandle.epicId
        ? projectedArtifactForLinkPath(
            deps.epicHandle.store.getState().artifacts,
            filePath,
            artifactEpicId,
          )
        : null;
    if (artifact === null) lifecycle.onAsyncFailure();
    else openResolvedArtifact(deps, lifecycle, { artifact, target });
    return;
  }
  const client = deps.client;
  if (client === null) {
    lifecycle.onAsyncFailure();
    return;
  }

  void fetchResolveArtifactByPath({
    queryClient: deps.queryClient,
    client,
    hostId: resolveHostId,
    epicId: artifactEpicId,
    filePath,
  })
    .then((artifact) => {
      if (lifecycle.isDisposed() || !lifecycle.isCurrent(clickToken)) return;
      if (artifact === null) onMiss();
      else openResolvedArtifact(deps, lifecycle, { artifact, target });
    })
    .catch(() => {
      if (lifecycle.isDisposed() || !lifecycle.isCurrent(clickToken)) return;
      lifecycle.onAsyncFailure();
    });
}

function openAfterArtifactMiss(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  clickToken: number,
): void {
  if (!lifecycle.isLive()) return;
  if (deriveArtifactPathLayoutRootAgnostic(link.path, null) !== null) {
    if (!openChatWorkspaceFilePreview(deps, lifecycle, link, false))
      lifecycle.onAsyncFailure();
    return;
  }
  // A bundle-shaped path can also name an ordinary workspace file.
  if (isAbsolutePath(link.path)) {
    void resolveAndOpenAbsoluteWorkspaceFile(deps, lifecycle, link, {
      clickToken,
    });
  } else {
    void resolveAndOpenRelativeWorkspaceFile(deps, lifecycle, link, {
      clickToken,
    });
  }
}

/**
 * Plain links resolve against the chat's working directories and open as a
 * workspace-file preview stamped with the CHAT's host for life (NOT the active
 * host — file tabs keep `tabHostId`).
 *
 * When the in-root resolution misses and `synthesizeOutOfRoot` is set, an
 * ABSOLUTE path belonging to no bound root is opened by treating its own
 * directory as the workspace root (`workspaceFileRefFromAbsoluteFilePath`) — the
 * deliberate "open any agent-emitted file" capability. Only the plain-file
 * branch passes `true`; the artifact-resolve fallbacks pass `false`, so a
 * deleted / not-yet-minted artifact whose `index.md` is out-of-root stays a safe
 * no-op rather than opening an error tile (CL-1).
 *
 * Returns `false` (unhandled) for a torn-down tab, a missing host, a directory,
 * or a path that resolves to neither a bound root nor (when permitted) an
 * absolute file.
 */
function openChatWorkspaceFilePreview(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  synthesizeOutOfRoot: boolean,
): boolean {
  if (lifecycle.isDisposed()) return false;
  // Every caller reaches here without having found the file.
  if (deps.hostId === null || link.isDirectory || link.mustExist) return false;
  // In-root files keep their root-relative ref (correct header + identity).
  // Only the plain-file branch falls back to synthesizing a root from an
  // out-of-root absolute path's own directory.
  const ref =
    workspaceFileRefFromLinkPath(deps.hostId, deps.workspaceRoots, link.path) ??
    (synthesizeOutOfRoot && isAbsolutePath(link.path)
      ? workspaceFileRefFromAbsoluteFilePath(deps.hostId, link.path)
      : null);
  return ref !== null && openUnprobedWorkspaceRef(deps, lifecycle, link, ref);
}

/**
 * A workspace file link opened with no existence probe, for a chat whose
 * computer cannot be asked: an absolute path's in-root ref (else its own
 * directory as the root), a relative path against the chat's first root. The
 * file tile it opens says the file is on an unreachable computer. `false`
 * when the path names no file the chat's roots can place.
 */
function openWorkspaceFileUnprobed(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  clickToken: number,
): boolean {
  if (
    lifecycle.isDisposed() ||
    deps.hostId === null ||
    link.isDirectory ||
    link.mustExist
  )
    return false;
  if (isAbsolutePath(link.path)) {
    return openChatWorkspaceFilePreview(deps, lifecycle, link, true);
  }
  const ref =
    candidateWorkspaceFileRefsForRelativeLinkPath(
      deps.hostId,
      deps.workspaceRoots,
      link.path,
    )?.[0] ?? null;
  if (ref === null || isIndexedWorkspaceArtifact(deps, ref)) return false;
  openResolvedWorkspaceTarget(deps, lifecycle, link, {
    ref,
    clickToken,
    isWorkspaceCurrent: null,
  });
  return true;
}

function openUnprobedWorkspaceRef(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  ref: WorkspaceFileRef,
): boolean {
  if (isIndexedWorkspaceArtifact(deps, ref)) return false;
  if (lifecycle.madeAtStart && isOwnWorkspaceArtifact(deps, ref))
    lifecycle.onArtifactLoading?.();
  else openWorkspaceFileRef(deps, lifecycle, link, ref);
  return true;
}

function isIndexedWorkspaceArtifact(
  deps: ChatLinkPolicyDeps,
  ref: WorkspaceFileRef,
): boolean {
  return (
    (deps.indexPathSource ?? null) !== null && isOwnWorkspaceArtifact(deps, ref)
  );
}

function isOwnWorkspaceArtifact(
  deps: ChatLinkPolicyDeps,
  ref: WorkspaceFileRef,
): boolean {
  return (
    artifactEpicIdFromLinkPath(joinPath(ref.workspacePath, ref.filePath)) ===
    deps.openEpicId
  );
}

/**
 * A `:line` target is transient and NOT part of tab identity: record it on
 * the (tab, content-id)-keyed reveal channel IMMEDIATELY BEFORE the open so
 * the tile (new or re-focused, deduped on `ref.id`) reads the fresh value on
 * mount / nonce change, then re-clicking a different line reuses the same tab
 * and re-scrolls. Artifact links carry no line, so only the plain-file paths
 * that call this touch the channel.
 */
function openWorkspaceFileRef(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  ref: WorkspaceFileRef,
): void {
  lifecycle.open(() => {
    if (link.line !== null && !deps.peek) {
      setWorkspaceFileRevealTarget(deps.tabId, ref.id, link.line, link.col);
    }
    deps.openTile(chatLinkOpenIntent(deps.tabId, ref), "user");
  });
}

/** The click's supersession token, checked when the existence probe settles. */
interface WorkspaceFileProbeTarget {
  readonly clickToken: number;
}

/**
 * A workspace-file probe can resolve a relative link into the artifact tree.
 * Reclassify that winner through the same artifact resolver as a direct link,
 * so both paths open the artifact tile instead of its source file.
 */
export interface ResolvedWorkspaceFileTarget {
  readonly ref: WorkspaceFileRef;
  /** The click's supersession token, checked when the resolve settles. */
  readonly clickToken: number;
  readonly isWorkspaceCurrent: (() => boolean) | null;
}

/** Workspace proof belongs to the requester that made the existence probe. */
export function captureWorkspaceFileAuthority(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
): (() => boolean) | null {
  if ((deps.indexPathSource ?? null) === null) return null;
  const { workspaceClient: client, hostId } = deps;
  const ready = readHostReadiness(client);
  const endpoint = client?.getActiveHost()?.websocketUrl;
  return () => {
    const current = readHostReadiness(client);
    return (
      lifecycle.isWorkspaceBindingCurrent?.() !== false &&
      ready.canExecute &&
      ready.hostId === hostId &&
      current.canExecute &&
      current.hostId === hostId &&
      current.requestContextUserId === ready.requestContextUserId &&
      client?.getActiveHost()?.websocketUrl === endpoint
    );
  };
}

/**
 * Holds a click, once it turns to the chat's folders, to those folders and
 * their computer as they are at the press: a file that no answer finds still
 * opens under them. A computer that is not ready at the press has nothing to
 * lose, so only the chat's own folders then count.
 */
function captureClickWorkspace(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
): () => void {
  const authority = captureWorkspaceFileAuthority(deps, lifecycle);
  if (authority === null) return () => undefined;
  const stands = authority()
    ? authority
    : () => lifecycle.isWorkspaceBindingCurrent?.() !== false;
  return () => lifecycle.requires(stands);
}

export function openResolvedWorkspaceTarget(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  resolved: ResolvedWorkspaceFileTarget,
): void {
  const { ref, clickToken, isWorkspaceCurrent } = resolved;
  if (isWorkspaceCurrent !== null) lifecycle.requires(isWorkspaceCurrent);
  if (!lifecycle.isLive()) return;
  const fullPath = joinPath(ref.workspacePath, ref.filePath);
  const artifactEpicId = artifactEpicIdFromLinkPath(fullPath);
  if (lifecycle.madeAtStart && artifactEpicId === deps.openEpicId) {
    lifecycle.onArtifactLoading?.();
    return;
  }
  const source = indexSourceForLinkEpic(deps, artifactEpicId);
  if (source !== null) {
    void openIndexedChatArtifact(deps, lifecycle, {
      source,
      path: fullPath,
      clickToken,
      // A probe may use a synthetic root for an out-of-workspace path.
      onNotFound: deps.workspaceRoots.includes(ref.workspacePath)
        ? () => openWorkspaceFileRef(deps, lifecycle, link, ref)
        : null,
    });
    return;
  }
  if (artifactEpicId === null) {
    openWorkspaceFileRef(deps, lifecycle, link, ref);
    return;
  }
  resolveAndOpenArtifactLink(deps, lifecycle, {
    artifactEpicId,
    filePath: fullPath,
    clickToken,
    onMiss: () => openWorkspaceFileRef(deps, lifecycle, link, ref),
  });
}

/**
 * Resolves as soon as the priority order can be DECIDED without waiting for
 * every probe: the winning index is the first `true` that has no still-
 * pending candidate before it (an earlier candidate's eventual `true` would
 * always outrank a later one, so a later `true` can't be trusted until every
 * earlier index is known). Resolves `-1` once every candidate has settled
 * `false`. A lower-priority probe still pending after the winner is decided
 * is left to settle on its own; its result is simply never read.
 *
 * A REJECTED probe is treated as `false`, the same as a settled miss - most
 * callers here already swallow their own transport errors
 * (`fetchWorkspaceFileExists` never rejects), but a caller that races a raw
 * RPC promise (e.g. an artifact-resolve candidate) must not be able to hang
 * this race forever: an unobserved rejection would leave that slot
 * permanently pending, blocking every later-priority candidate from ever
 * being decided and leaving the whole race unsettled.
 */
export function firstEagerlyTrueIndex(
  probes: ReadonlyArray<Promise<boolean>>,
): Promise<number> {
  if (probes.length === 0) return Promise.resolve(-1);
  return new Promise((resolve) => {
    const results: Array<boolean | undefined> = probes.map(() => undefined);
    let decided = false;
    const tryDecide = (): void => {
      if (decided) return;
      const firstPendingIndex = results.findIndex((r) => r === undefined);
      const firstTrueIndex = results.findIndex((r) => r === true);
      const decidedTrue =
        firstTrueIndex !== -1 &&
        (firstPendingIndex === -1 || firstTrueIndex < firstPendingIndex);
      if (decidedTrue) {
        decided = true;
        resolve(firstTrueIndex);
        return;
      }
      if (firstPendingIndex === -1) {
        decided = true;
        resolve(-1);
      }
    };
    probes.forEach((probe, index) => {
      void probe
        .then((value) => {
          results[index] = value;
          tryDecide();
        })
        .catch(() => {
          results[index] = false;
          tryDecide();
        });
    });
  });
}

/** Only a complete set of error-free misses can establish absence. A read
 * error in one root must neither report a failure nor prevent another winning. */
async function probeWorkspaceFiles(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry>,
  hostId: string,
  candidates: ReadonlyArray<WorkspaceFileRef>,
): Promise<WorkspaceFileRef | "missing" | "unavailable"> {
  const lookup = { readFailed: false };
  const probes = candidates.map((ref) =>
    fetchWorkspaceFileExists({
      queryClient,
      client,
      hostId,
      workspacePath: ref.workspacePath,
      filePath: ref.filePath,
      onReadError: () => {
        lookup.readFailed = true;
      },
    }),
  );
  const index = await firstEagerlyTrueIndex(probes);
  if (index !== -1) return candidates[index];
  return lookup.readFailed ? "unavailable" : "missing";
}

/**
 * Resolves a RELATIVE plain-file link against every one of the chat's bound
 * roots and opens the first one that actually exists. Roots may be unrelated
 * sibling worktrees on disk, so - unlike an absolute path's deterministic
 * longest-prefix match - the right root can't be picked by string matching
 * alone; each candidate is probed via `workspace.readFile` (existence-only,
 * `maxBytes: 1`) THROUGH `deps.workspaceClient` (the chat's OWN bound host,
 * not the app-wide `deps.client`) at click time, run concurrently, and the
 * first-BY-PRIORITY-ORDER hit wins as soon as it's decided (`firstEagerlyTrueIndex`)
 * - a fast root-0 hit opens immediately rather than waiting on a slow
 * lower-priority root that can no longer change the outcome.
 *
 * Mirrors `resolveAndOpenArtifactLink`'s lifecycle guards: a torn-down tab or
 * a superseding later click drops this resolve silently; finding no existing
 * candidate reports `onAsyncFailure` (the click-failure toast). A `null`
 * `hostId` or not-yet-resolved `workspaceClient` fails the same way - there is
 * no host to probe against.
 */
function resolveAndOpenRelativeWorkspaceFile(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  target: WorkspaceFileProbeTarget,
): Promise<void> {
  if (deps.hostId === null || deps.workspaceClient === null) {
    lifecycle.onAsyncFailure();
    return Promise.resolve();
  }
  const hostId = deps.hostId;
  const workspaceClient = deps.workspaceClient;
  const candidates = candidateWorkspaceFileRefsForRelativeLinkPath(
    hostId,
    deps.workspaceRoots,
    link.path,
  );
  if (candidates === null) {
    lifecycle.onAsyncFailure();
    return Promise.resolve();
  }
  const isWorkspaceCurrent = captureWorkspaceFileAuthority(deps, lifecycle);
  return probeWorkspaceFiles(
    deps.queryClient,
    workspaceClient,
    hostId,
    candidates,
  ).then((result) => {
    if (lifecycle.isDisposed()) return;
    if (!lifecycle.isCurrent(target.clickToken)) return;
    if (typeof result === "string") {
      if (link.mustExist && result === "missing" && lifecycle.onFileMissing)
        lifecycle.onFileMissing();
      else lifecycle.onAsyncFailure();
      return;
    }
    openResolvedWorkspaceTarget(deps, lifecycle, link, {
      ref: result,
      clickToken: target.clickToken,
      isWorkspaceCurrent,
    });
  });
}

/**
 * The last resort for an ABSOLUTE link whose local existence probes all
 * missed: tries `directoryIndexPath` (the href suffixed with `index.md`)
 * through the root-prefix-agnostic artifact resolver ONCE, and only calls
 * `openDirectFallback` if that candidate is outside the artifact tree or
 * the resolver reports a miss.
 *
 * Exists because a foreign-prefix artifact directory (a collaborator's
 * home, a different device's `~/.traycer`) can never win the local
 * existence-probe race - `workspace.readFile` only sees THIS machine's
 * filesystem - even though the RPC would resolve it correctly, since it
 * matches the `epics/<id>/artifacts/<chain>/index.md` marker as a
 * SUBSEQUENCE anywhere in the path rather than requiring a local prefix
 * match.
 */
function resolveArtifactShapedFallback(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  fallback: {
    readonly clickToken: number;
    readonly directoryIndexPath: string;
    readonly openDirectFallback: () => void;
  },
): void {
  const { clickToken, directoryIndexPath, openDirectFallback } = fallback;
  const artifactEpicId = artifactEpicIdFromLinkPath(directoryIndexPath);
  if (lifecycle.madeAtStart && artifactEpicId === deps.openEpicId) {
    lifecycle.onArtifactLoading?.();
    return;
  }
  const source = indexSourceForLinkEpic(deps, artifactEpicId);
  if (source !== null) {
    void openIndexedChatArtifact(deps, lifecycle, {
      source,
      path: directoryIndexPath,
      clickToken,
      onNotFound: null,
    });
    return;
  }
  if (artifactEpicId === null) {
    openDirectFallback();
    return;
  }
  resolveAndOpenArtifactLink(deps, lifecycle, {
    artifactEpicId,
    filePath: directoryIndexPath,
    clickToken,
    onMiss: openDirectFallback,
  });
}

/**
 * Resolves an ABSOLUTE plain-file link that isn't already a deterministic
 * bound-root match into whichever of its two shapes actually exists: the
 * direct file, or (a slashless target that's really a directory reference)
 * its `index.md` (A, C1). Mirrors the relative resolver's existence-probe
 * race (`firstEagerlyTrueIndex`) rather than the old purely string-based
 * longest-prefix match, so a real file like `spec/README.md` is never
 * coerced into `spec/README.md/index.md` just because the suffixed form
 * would ALSO parse as artifact-shaped.
 *
 * When NEITHER local candidate probes true, a structurally artifact-shaped
 * candidate (the href suffixed with `index.md`) still gets one shot through
 * the root-prefix-agnostic artifact resolver before falling back to the
 * direct candidate: a foreign-prefix artifact directory (a collaborator's
 * home, a different device) will never probe true against THIS machine's
 * filesystem, but the resolver doesn't care about the literal prefix
 * (`resolveArtifactShapedFallback`, C1/#4). Only once that also misses does
 * this open the direct candidate anyway rather than failing the click -
 * unlike the relative case, an absolute link has no "wrong workspace"
 * ambiguity to fail safely out of, so this preserves the deliberate "open
 * any agent-emitted file" capability `openChatWorkspaceFilePreview` already
 * had for the synchronous case.
 */
function resolveAndOpenAbsoluteWorkspaceFile(
  deps: ChatLinkPolicyDeps,
  lifecycle: ChatLinkClick,
  link: MarkdownFileLink,
  target: WorkspaceFileProbeTarget,
): Promise<void> {
  const openDirectFallback = (): void => {
    if (lifecycle.isDisposed()) return;
    if (!lifecycle.isCurrent(target.clickToken)) return;
    if (!openChatWorkspaceFilePreview(deps, lifecycle, link, true)) {
      lifecycle.onAsyncFailure();
    }
  };
  // Computed from `link.path` alone (no host/workspace dependency), so it's
  // available even in the no-workspace-client branch below, where the
  // artifact resolver - bound to `deps.client`/`deps.activeHostId`, NOT
  // `deps.hostId`/`deps.workspaceClient` - can still be worth a try.
  const directoryIndexPath = joinPath(link.path, EPIC_ARTIFACT_INDEX_FILENAME);
  if (deps.hostId === null || deps.workspaceClient === null) {
    resolveArtifactShapedFallback(deps, lifecycle, {
      clickToken: target.clickToken,
      directoryIndexPath,
      openDirectFallback,
    });
    return Promise.resolve();
  }
  const hostId = deps.hostId;
  const workspaceClient = deps.workspaceClient;
  const candidates = candidateWorkspaceFileRefsForAbsoluteLinkPath(
    hostId,
    deps.workspaceRoots,
    link.path,
  );
  if (candidates === null) {
    openDirectFallback();
    return Promise.resolve();
  }
  const isWorkspaceCurrent = captureWorkspaceFileAuthority(deps, lifecycle);
  return probeWorkspaceFiles(
    deps.queryClient,
    workspaceClient,
    hostId,
    candidates,
  ).then((result) => {
    if (lifecycle.isDisposed()) return;
    if (!lifecycle.isCurrent(target.clickToken)) return;
    if (typeof result !== "string") {
      openResolvedWorkspaceTarget(deps, lifecycle, link, {
        ref: result,
        clickToken: target.clickToken,
        isWorkspaceCurrent,
      });
      return;
    }
    if (
      link.mustExist &&
      result === "missing" &&
      lifecycle.onFileMissing &&
      artifactEpicIdFromLinkPath(directoryIndexPath) === null
    ) {
      lifecycle.onFileMissing();
      return;
    }
    resolveArtifactShapedFallback(deps, lifecycle, {
      clickToken: target.clickToken,
      directoryIndexPath,
      openDirectFallback,
    });
  });
}
