import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  DraftSurfaceContext,
  DraftSurfaceIncarnationContext,
} from "@/providers/draft-surface-context";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

/**
 * Keyed per-draft mount point. The draft runtime registry sits beneath this
 * boundary without changing the top-level host's retention identity.
 */
export function DraftSurfaceProvider(props: {
  readonly draftId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const runtime = draftRuntimeRegistry.getOrHydrate(props.draftId);
  const [binding, setBinding] = useState<{
    readonly draftId: string | null;
    readonly runtime: DraftRuntime | null;
    readonly sourceRow: LandingDraftTab | null;
    readonly incarnation: number;
  }>(() => ({
    draftId: props.draftId,
    runtime,
    sourceRow:
      props.draftId === null
        ? null
        : (useLandingDraftStore
            .getState()
            .drafts.find((draft) => draft.id === props.draftId) ?? null),
    incarnation: 0,
  }));
  // Only a missing or invalidated runtime needs the row to wake a rebind.
  const row = useLandingDraftStore((state) => {
    if (
      props.draftId === null ||
      (binding.draftId === props.draftId &&
        binding.runtime !== null &&
        runtime === binding.runtime &&
        !binding.runtime.hasInvalidatedSource())
    )
      return null;
    return state.drafts.find((draft) => draft.id === props.draftId) ?? null;
  });
  const subscribeRuntime = useCallback(
    (listener: () => void) =>
      binding.runtime?.store.subscribe(listener) ?? (() => {}),
    [binding.runtime],
  );
  const runtimeInvalidationVersion = useCallback(
    () => binding.runtime?.invalidationVersion() ?? 0,
    [binding.runtime],
  );
  useSyncExternalStore(
    subscribeRuntime,
    runtimeInvalidationVersion,
    runtimeInvalidationVersion,
  );
  const [, retryAttach] = useState(0);
  if (binding.draftId !== props.draftId) {
    setBinding({
      draftId: props.draftId,
      runtime,
      sourceRow: row,
      incarnation: 0,
    });
  } else if (runtime !== null && binding.runtime !== runtime) {
    setBinding({
      draftId: props.draftId,
      runtime,
      sourceRow: row,
      incarnation:
        binding.incarnation +
        (binding.runtime?.hasInvalidatedSource() === true ? 1 : 0),
    });
  }

  useEffect(() => {
    const runtime = binding.runtime;
    if (runtime === null) return;
    const sameSource = (): boolean => {
      const matches = useLandingDraftStore
        .getState()
        .drafts.filter((draft) => draft.id === runtime.draftId);
      return matches.length === 1 && matches[0] === binding.sourceRow;
    };
    if (!draftRuntimeRegistry.attachRuntime(runtime, sameSource)) {
      // Render again once this commit settles, to bind whatever replaced it.
      let retry = true;
      queueMicrotask(() => {
        if (retry) retryAttach((value) => value + 1);
      });
      return () => {
        retry = false;
      };
    }
    return () => draftRuntimeRegistry.detachRuntime(runtime);
  }, [binding.runtime, binding.sourceRow]);

  return (
    <DraftSurfaceContext.Provider value={props.draftId}>
      <DraftSurfaceIncarnationContext.Provider value={binding.incarnation}>
        {props.children}
      </DraftSurfaceIncarnationContext.Provider>
    </DraftSurfaceContext.Provider>
  );
}
