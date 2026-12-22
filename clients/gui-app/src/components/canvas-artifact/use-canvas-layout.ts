import { isWritablePermissionRole } from "@traycer-clients/shared/epic/permission-role";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  getOpenEpicRegistry,
  handleStreamClients,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  useEffectEvent,
  use,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type * as Y from "yjs";

import {
  CanvasLayoutStore,
  type CanvasLayoutState,
  type CanvasLayoutStorePort,
} from "./canvas-layout-store";
import {
  RecordsCanvasLayoutStore,
  type CanvasStreamClient,
} from "./records-canvas-layout-store";

export function useCanvasLayoutDocument(
  doc: Y.Doc | null,
  artifactId: string,
): CanvasLayoutStore | null {
  return useMemo(
    () => (doc === null ? null : new CanvasLayoutStore(doc, artifactId)),
    [doc, artifactId],
  );
}
interface CanvasBinding {
  readonly retain: (() => () => void) | null;
  readonly editorId: string | null;
  readonly viewOnly: boolean;
  readonly hostId: string | null;
  readonly identity: string | null;
  readonly generation: number | null;
  readonly owner: () => string | null;
}

function lostAccess(
  handle: OpenEpicStoreHandle | null,
  artifactId: string,
): boolean {
  if (!handle) return false;
  const state = handle.store.getState();
  return (
    state.accessLost ||
    state.epicDeleted !== null ||
    Object.hasOwn(state.deletedArtifacts.byId, artifactId) ||
    state.artifactRooms.readOnlyByArtifactId?.[artifactId] === true ||
    (state.permissionRole !== null &&
      !isWritablePermissionRole(state.permissionRole))
  );
}

export function useRecordsCanvasLayout(
  wsStreamClient: CanvasStreamClient | null,
  epicId: string,
  artifactId: string,
  binding: CanvasBinding,
): RecordsCanvasLayoutStore | null {
  const tabId = useEpicViewTabId();
  const context = use(EpicSessionContext);
  const {
    editorId,
    viewOnly,
    hostId,
    identity,
    generation: streamGeneration,
  } = binding;
  const readBinding = useEffectEvent(() => binding);
  const [entry, setEntry] = useState<{
    readonly handle: OpenEpicStoreHandle | null;
    readonly editorId: string | null;
    readonly tabId: string | null;
    readonly client: CanvasStreamClient;
    readonly epicId: string;
    readonly artifactId: string;
    readonly store: RecordsCanvasLayoutStore;
  } | null>(null);

  useEffect(() => {
    if (wsStreamClient === null) return;
    const next = new RecordsCanvasLayoutStore(
      wsStreamClient,
      epicId,
      artifactId,
    );
    const registry = getOpenEpicRegistry();
    const viewer = currentViewerGeneration();
    const generation = registry.getDisposalGeneration();
    const handle = context ?? registry.peek(epicId);
    const transport = handle && handleStreamClients.get(handle);
    const { retain: pin, owner } = readBinding();
    const sameViewer = () =>
      currentViewerGeneration() === viewer &&
      registry.getDisposalGeneration() === generation &&
      (streamGeneration === null || streamGeneration === viewer);
    const authorized = () =>
      sameViewer() && !viewOnly && !lostAccess(handle, artifactId);
    const sameBinding = () =>
      sameViewer() &&
      registry.peek(epicId) === handle &&
      (!handle ||
        (handle.epicId === epicId &&
          handle.hostId === hostId &&
          handleStreamClients.get(handle) === transport)) &&
      (identity === null || owner() === identity);
    const current = () =>
      authorized() &&
      sameBinding() &&
      !handle?.store.getState().writeSessionEnded;
    const scope =
      handle &&
      handle.userId !== null &&
      handle.hostId === hostId &&
      identity !== null &&
      tabId !== null &&
      editorId !== null
        ? JSON.stringify([
            viewer,
            generation,
            handle.userId,
            hostId,
            identity,
            tabId,
            editorId,
            artifactId,
          ])
        : null;
    next.bindTextOwner(current);
    let resumed = false;
    let mounted = true;
    let release: (() => void) | null = null;
    const stopViewer = subscribeViewerGeneration(() => next.revokeText());
    // A closed predecessor cannot observe a later revocation itself.
    // Require the same binding, but not a still-writable session.
    const revokeDetached = () => {
      if (!mounted || !scope || !sameBinding()) return;
      registry.detachedCanvasEditor(epicId, scope)?.discardPendingText();
    };
    const stopTask = handle?.store.subscribe(() => {
      if (lostAccess(handle, artifactId)) {
        revokeDetached();
        next.revokeText();
      }
    });
    const dispose = () => {
      stopViewer();
      stopTask?.();
      unsubscribe();
      next.dispose();
    };
    const resumeIfReady = () => {
      if (next.hasTextAccessLoss() || lostAccess(handle, artifactId))
        revokeDetached();
      if (!authorized()) {
        next.revokeText();
      } else if (
        mounted &&
        !resumed &&
        scope &&
        next.isReady() &&
        !next.getSnapshot().readOnly &&
        current()
      ) {
        resumed = true;
        const source = registry.detachedCanvasEditor(epicId, scope);
        if (source instanceof RecordsCanvasLayoutStore) next.resumeText(source);
      }
    };
    const publish = () => {
      resumeIfReady();
      // Keep the original subscription until settlement or an authorized handoff.
      if (next.hasInterruptedText()) {
        if (!release) {
          const unpin = pin?.();
          const unregister = registry.holdCanvasDraft(epicId, {
            tabId,
            scope,
            editor: next,
            detached: () => !mounted && authorized(),
          });
          const settle = getEpicSessionController().holdOwedWrite(epicId);
          release = () => {
            unregister();
            settle();
            unpin?.();
          };
        }
      } else if (release) {
        const finish = release;
        release = null;
        if (!mounted) dispose();
        finish();
      }
      if (!mounted) return;
      if (next.isReady() || next.hasOpenFailed()) {
        setEntry({
          handle: context,
          editorId,
          tabId,
          client: wsStreamClient,
          epicId,
          artifactId,
          store: next,
        });
      }
    };
    const unsubscribe = next.subscribe(publish);
    publish();
    return () => {
      mounted = false;
      if (!release) dispose();
      setEntry((current) => (current?.store === next ? null : current));
    };
  }, [
    wsStreamClient,
    epicId,
    artifactId,
    tabId,
    context,
    editorId,
    viewOnly,
    hostId,
    identity,
    streamGeneration,
  ]);

  if (
    entry === null ||
    wsStreamClient === null ||
    !entry.store.isActive() ||
    entry.handle !== context ||
    entry.editorId !== editorId ||
    entry.tabId !== tabId ||
    entry.client !== wsStreamClient ||
    entry.epicId !== epicId ||
    entry.artifactId !== artifactId
  ) {
    return null;
  }
  return entry.store;
}
export function useCanvasLayoutState(
  store: CanvasLayoutStorePort,
): CanvasLayoutState {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
