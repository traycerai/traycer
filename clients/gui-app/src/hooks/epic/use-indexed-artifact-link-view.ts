import { use, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";

interface WorkspaceLinkBinding {
  readonly client: IndexArtifactPathSource["client"];
  readonly hostId: string | null;
  readonly roots: readonly string[];
}

interface IndexedArtifactLinkView {
  readonly isCurrentView: () => boolean;
  readonly isWorkspaceBindingCurrent: () => boolean;
}

/** Retire indexed link work when its authored view moves or becomes hidden. */
export function useIndexedArtifactLinkView({
  source,
  epicId,
  tabId,
  artifactId,
  retirePending,
  workspace,
}: {
  readonly source: IndexArtifactPathSource | null;
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string | null;
  readonly retirePending: () => void;
  readonly workspace: WorkspaceLinkBinding;
}): IndexedArtifactLinkView {
  const visible = use(PaneVisibilityContext);
  const view = useMemo(
    () => ({ source, epicId, tabId, artifactId, visible }),
    [source, epicId, tabId, artifactId, visible],
  );
  const current = useRef<typeof view | null>(null);
  useLayoutEffect(() => {
    current.current = view;
    return () => {
      current.current = null;
      if (view.source !== null) retirePending();
    };
  }, [view, retirePending]);
  const isCurrentView = useCallback(
    (): boolean =>
      view.source === null
        ? current.current?.source === null
        : current.current === view && view.visible,
    [view],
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
