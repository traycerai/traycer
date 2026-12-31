import { use, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";

interface WorkspaceLinkBinding {
  readonly client: IndexArtifactPathSource["client"];
  readonly hostId: string | null;
  readonly roots: readonly string[];
}

interface IndexedArtifactLinkView {
  readonly isCurrentView: () => boolean;
  readonly isWorkspaceBindingCurrent: () => boolean;
}

/**
 * Retire a paged task's link work when its authored view moves or becomes
 * hidden. A hold of the index does neither: the click is still wanted, and
 * reports what the hold cost it.
 */
export function useIndexedArtifactLinkView({
  epicId,
  tabId,
  artifactId,
  retirePending,
  workspace,
}: {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string | null;
  readonly retirePending: () => void;
  readonly workspace: WorkspaceLinkBinding;
}): IndexedArtifactLinkView {
  const visible = use(PaneVisibilityContext);
  const paged = useArtifactIndexDisplaySession() !== null;
  const view = useMemo(
    () => ({ epicId, tabId, artifactId }),
    [epicId, tabId, artifactId],
  );
  const current = useRef<{
    readonly view: typeof view;
    readonly visible: boolean;
  } | null>(null);
  const pagedNow = useRef(paged);
  useLayoutEffect(() => {
    pagedNow.current = paged;
  }, [paged]);
  useLayoutEffect(() => {
    current.current = { view, visible };
    return () => {
      current.current = null;
      if (pagedNow.current) retirePending();
    };
  }, [view, visible, retirePending]);
  // Asks for the visibility as it is called and keeps its identity as that
  // changes, or every link of a chat would be drawn again at each switch.
  const isCurrentView = useCallback(
    (): boolean =>
      paged
        ? current.current?.view === view && current.current.visible
        : current.current !== null,
    [paged, view],
  );

  const { client, hostId, roots } = workspace;
  const workspaceRootsKey = useMemo(() => JSON.stringify(roots), [roots]);
  const workspaceBinding = useMemo(
    () => ({ client, hostId, workspaceRootsKey }),
    [client, hostId, workspaceRootsKey],
  );
  const currentWorkspace = useRef<typeof workspaceBinding | null>(null);
  useLayoutEffect(() => {
    currentWorkspace.current = workspaceBinding;
    return () => {
      currentWorkspace.current = null;
    };
  }, [workspaceBinding]);
  const isWorkspaceBindingCurrent = useCallback(
    (): boolean => currentWorkspace.current === workspaceBinding,
    [workspaceBinding],
  );

  return { isCurrentView, isWorkspaceBindingCurrent };
}
