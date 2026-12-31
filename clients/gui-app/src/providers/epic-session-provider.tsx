import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import {
  getEpicSessionController,
  type EpicSessionTabSnapshot,
} from "@/lib/registries/epic-session-controller";
// For its side effect: the open-tab projection that gives the controller its
// membership. Imported here as well as by the tab host so that wherever a
// provider can mount, the tab it mounts for is already a member.
import "@/lib/epics/epic-parking-open-tabs";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import {
  ArtifactIndexAcquiringContext,
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";

interface EpicSessionProviderProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}

/**
 * The tab store determines membership. Mounting a surface for a closed tab
 * cannot acquire a session. An attached, visible pane holds the session
 * resident. After detach, the cap and parking policy govern residency.
 * The controller handles acquisition, host changes and release.
 */
export function EpicSessionProvider(
  props: EpicSessionProviderProps,
): ReactNode {
  const { epicId, tabId, children } = props;
  const controller = getEpicSessionController();

  // Opening the task is what retires its imported-unseen dot, and every open
  // path - list click, palette, deep link - mounts this provider.
  useEffect(() => {
    useImportedUnseenStore.getState().markSeen(epicId);
  }, [epicId]);

  const navigate = useNavigate();

  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const readSnapshot = useCallback(
    (): EpicSessionTabSnapshot => controller.readTabSnapshot(epicId, tabId),
    [controller, epicId, tabId],
  );
  const snapshot = useSyncExternalStore(subscribe, readSnapshot);

  useEffect(
    () => controller.attachSurface(epicId, tabId),
    [controller, epicId, tabId],
  );

  // Another window owns this TAB, so the controller has discarded it here.
  // Leaving the route is the one part of that only a mounted surface can do.
  useEffect(
    () =>
      controller.subscribeOwnershipDenied((deniedEpicId, deniedTabId) => {
        if (deniedEpicId !== epicId || deniedTabId !== tabId) return;
        void navigate({ to: "/epics", replace: true });
      }),
    [controller, epicId, navigate, tabId],
  );

  const retry = useCallback(() => {
    controller.retry(epicId);
  }, [controller, epicId]);
  const openOnOriginalHost = useCallback(() => {
    controller.openOnOriginalHost(epicId);
  }, [controller, epicId]);
  const {
    artifactIndexSession,
    artifactIndexAcquiring,
    artifactIndexDisplaySession,
    desktopOwnershipClaimed,
    handle,
    presentation,
    sessionHostClient,
  } = snapshot;
  const sessionPresentation = useMemo(
    () => ({
      ...presentation,
      desktopOwnershipClaimed,
      retry,
      openOnOriginalHost,
    }),
    [desktopOwnershipClaimed, openOnOriginalHost, presentation, retry],
  );

  return (
    <EpicSessionContext.Provider value={handle}>
      <EpicSessionPresentationContext.Provider value={sessionPresentation}>
        <EpicSessionHostClientContext.Provider value={sessionHostClient}>
          <ArtifactIndexSessionContext.Provider value={artifactIndexSession}>
            <ArtifactIndexDisplaySessionContext.Provider
              value={artifactIndexDisplaySession}
            >
              <ArtifactIndexAcquiringContext value={artifactIndexAcquiring}>
                {children}
              </ArtifactIndexAcquiringContext>
            </ArtifactIndexDisplaySessionContext.Provider>
          </ArtifactIndexSessionContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionPresentationContext.Provider>
    </EpicSessionContext.Provider>
  );
}
