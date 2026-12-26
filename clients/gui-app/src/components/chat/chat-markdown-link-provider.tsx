import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import { useIndexedArtifactLinkView } from "@/hooks/epic/use-indexed-artifact-link-view";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { isPagedLinkTask } from "@/lib/links/paged-link-click";
import { projectedArtifactFileForLinkPath } from "@/lib/artifacts/projected-artifact-file";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
  type MarkdownTaskArtifactFiles,
} from "@/markdown/links/markdown-link-context";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  buildChatLinkPolicy,
  linkAwaitingRecords,
  peekChatLinkTile,
  type ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
import {
  ChatFileLinkDragContext,
  type ChatFileLinkDrag,
} from "@/components/chat/use-file-link-drag-source";
import { useChatComputerOutOfReach } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { toast } from "sonner";

interface ChatMarkdownLinkProviderProps {
  /** The chat tab whose group a file link opens its new tab into. */
  readonly tabId: string;
  /** The chat's working directories, used to resolve a link path to a file. */
  readonly workspaceRoots: ReadonlyArray<string>;
  readonly children: ReactNode;
}

/**
 * Wires the chat's file-link handler into context. The link-resolution policy
 * itself lives in `buildChatLinkPolicy` (a pure builder, unit-testable without a
 * React tree); this component owns only the React lifecycle the policy needs:
 * the projection-wait cancel handle and the disposed flag, plus the unmount
 * effect that tears down an in-flight wait. Those are exposed to the builder as
 * accessor deps so a superseding click or an unmount can cancel a wait without
 * the builder owning hooks. See `buildChatLinkPolicy` for the link semantics.
 */
export function ChatMarkdownLinkProvider({
  tabId,
  workspaceRoots,
  children,
}: ChatMarkdownLinkProviderProps) {
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const tabHostId = useTabHostId();
  const tabHostClient = useTabHostClient();
  const indexPathSource = useIndexArtifactPathSource();
  const computerOutOfReach = useChatComputerOutOfReach();
  const navigate = useNavigate();
  const openEpicId = useOpenEpicId();
  const epicHandle = useOpenEpicHandle();

  // The same-epic open kicks off a projection wait (`store.subscribe` + a 30s
  // timeout) that settles asynchronously. Retain its cancel handle so a
  // superseding click or an unmount tears it down — otherwise it can fire into
  // a torn-down tab. `disposedRef` additionally suppresses the deferred opens
  // and error reports once unmounted.
  const pendingProjectedOpenCancelRef = useRef<(() => void) | null>(null);
  const disposedRef = useRef(false);
  // Monotonic supersession token: each click bumps it so a slow earlier RPC
  // that settles after a newer click drops instead of clobbering it.
  const clickTokenRef = useRef(0);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      pendingProjectedOpenCancelRef.current?.();
      pendingProjectedOpenCancelRef.current = null;
    };
  }, []);

  const supersedePendingFileLink = useCallback((): number => {
    clickTokenRef.current += 1;
    pendingProjectedOpenCancelRef.current?.();
    pendingProjectedOpenCancelRef.current = null;
    return clickTokenRef.current;
  }, []);

  const { isCurrentView, isWorkspaceBindingCurrent } =
    useIndexedArtifactLinkView({
      epicId: openEpicId,
      tabId,
      artifactId: null,
      retirePending: supersedePendingFileLink,
      workspace: {
        client: tabHostClient,
        hostId: tabHostId,
        roots: workspaceRoots,
      },
    });

  const policyDeps = useMemo<ChatLinkPolicyDeps | null>(() => {
    if (tabHostClient === null && indexPathSource === null) return null;
    return {
      tabId,
      hostId: tabHostId,
      workspaceRoots,
      activeHostId: tabHostId,
      openEpicId,
      epicHandle,
      queryClient,
      client: tabHostClient,
      indexPathSource,
      workspaceClient: tabHostClient,
      computerOutOfReach,
      navigate,
      openTile,
      peek: false,
    };
  }, [
    epicHandle,
    indexPathSource,
    navigate,
    openEpicId,
    openTile,
    queryClient,
    computerOutOfReach,
    tabHostClient,
    tabHostId,
    tabId,
    workspaceRoots,
  ]);

  const runChatLink = useMemo(
    () => (policyDeps === null ? null : buildChatLinkPolicy(policyDeps)),
    [policyDeps],
  );

  const taskArtifactFiles = useMemo<MarkdownTaskArtifactFiles | null>(
    () =>
      tabHostClient === null
        ? null
        : {
            taskId: openEpicId,
            find: (path) =>
              projectedArtifactFileForLinkPath({
                artifacts: epicHandle.store.getState().artifacts,
                epicId: openEpicId,
                linkPath: path,
                client: tabHostClient,
              }),
          },
    [epicHandle, openEpicId, tabHostClient],
  );

  const linkPolicy = useMemo<MarkdownLinkPolicy>(
    () => ({
      supersedePendingFileLink,
      taskArtifactFiles,
      // The lifecycle accessors are built HERE, inside the click handler, so
      // reading the refs' `.current` happens at click / wait-settle time (an
      // event context) — never during render. That keeps `buildChatLinkPolicy`
      // a pure, hookless function while the cancel handle + disposed flag stay
      // owned by this component's refs and unmount effect.
      openFileLink: (link) => {
        if (!isCurrentView()) return true;
        const reportFailure = (): void => {
          if (!link.mustExist) toast("Couldn't open link");
          else if (computerOutOfReach)
            toast("Can't reach the computer this file is on");
          else toast("This file is unavailable");
        };
        const reportLoading = (): void => {
          toast("Loading artifacts…");
        };
        if (runChatLink === null) {
          const loading = linkAwaitingRecords(
            epicHandle,
            artifactEpicIdFromLinkPath(link.path),
          );
          if (loading || isPagedLinkTask(epicHandle))
            supersedePendingFileLink();
          if (loading) reportLoading();
          else reportFailure();
          return true;
        }
        return runChatLink(link, {
          isDisposed: () => disposedRef.current,
          getPendingProjectedOpenCancel: () =>
            pendingProjectedOpenCancelRef.current,
          setPendingProjectedOpenCancel: (cancel) => {
            pendingProjectedOpenCancelRef.current = cancel;
          },
          beginClick: supersedePendingFileLink,
          isCurrent: (token) =>
            token === clickTokenRef.current && isCurrentView(),
          isWorkspaceBindingCurrent,
          onAsyncFailure: reportFailure,
          onArtifactLoading: reportLoading,
          onFileMissing: () => toast("This file isn't there anymore"),
        });
      },
    }),
    [
      computerOutOfReach,
      epicHandle,
      isCurrentView,
      isWorkspaceBindingCurrent,
      runChatLink,
      supersedePendingFileLink,
      taskArtifactFiles,
    ],
  );

  const fileLinkDrag = useMemo<ChatFileLinkDrag | null>(
    () =>
      policyDeps === null
        ? null
        : {
            epicId: openEpicId,
            viewTabId: tabId,
            peekTile: (link, found) =>
              peekChatLinkTile(policyDeps, link, found),
          },
    [openEpicId, policyDeps, tabId],
  );

  return (
    <MarkdownLinkContext.Provider value={linkPolicy}>
      <ChatFileLinkDragContext.Provider value={fileLinkDrag}>
        {children}
      </ChatFileLinkDragContext.Provider>
    </MarkdownLinkContext.Provider>
  );
}
