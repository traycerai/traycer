import {
  use,
  useRef,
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

import { ComposerCompositionContext } from "@/components/chat/composer/composer-composition";
interface Binding {
  readonly draftId: string | null;
  readonly runtime: DraftRuntime | null;
  readonly sourceRow: LandingDraftTab | null;
  readonly incarnation: number;
}

function draftRow(draftId: string | null): LandingDraftTab | null {
  if (draftId === null) return null;
  return (
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId) ?? null
  );
}

function bindDraft(draftId: string | null, incarnation: number): Binding {
  return {
    draftId,
    runtime: draftRuntimeRegistry.getOrHydrate(draftId),
    sourceRow: draftRow(draftId),
    incarnation,
  };
}

/**
 * Keyed per-draft mount point. The draft runtime registry sits beneath this
 * boundary without changing the top-level host's retention identity.
 */
export function DraftSurfaceProvider(props: {
  readonly draftId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const [binding, setBinding] = useState(() => bindDraft(props.draftId, 0));
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopRows = useLandingDraftStore.subscribe(listener);
      const stopRuntime = binding.runtime?.store.subscribe(listener);
      return () => {
        stopRows();
        stopRuntime?.();
      };
    },
    [binding.runtime],
  );
  // A failed move can return the same draft ID with a different writer
  // before React draws again. Observe the returned row, keeping the old
  // binding through a gap. Hydration creates a writer and belongs outside
  // the store notification, which can run during the transfer.
  const replacementRow = useCallback(
    () =>
      binding.runtime !== null &&
      draftRuntimeRegistry.isCurrentRuntime(binding.runtime)
        ? null
        : draftRow(binding.draftId),
    [binding.draftId, binding.runtime],
  );
  const replacement = useSyncExternalStore(
    subscribe,
    replacementRow,
    replacementRow,
  );
  if (binding.draftId !== props.draftId) {
    setBinding(bindDraft(props.draftId, 0));
  } else if (replacement !== null) {
    const next = bindDraft(replacement.id, binding.incarnation + 1);
    if (next.runtime !== null) setBinding(next);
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
        if (!retry) return;
        const next = bindDraft(runtime.draftId, binding.incarnation + 1);
        if (next.runtime !== null && next.runtime !== runtime) setBinding(next);
      });
      return () => {
        retry = false;
      };
    }
    return () => draftRuntimeRegistry.detachRuntime(runtime);
  }, [binding]);

  const report = use(ComposerCompositionContext);
  const finishComposition = useRef<(() => void) | undefined>(undefined);
  const composing = useCallback(
    (active: boolean) => {
      if (active) {
        if (!finishComposition.current)
          finishComposition.current = binding.runtime?.beginWork();
      } else {
        finishComposition.current?.();
        finishComposition.current = undefined;
      }
      report?.(active);
    },
    [binding.runtime, report],
  );
  return (
    <DraftSurfaceContext.Provider value={props.draftId}>
      <DraftSurfaceIncarnationContext.Provider value={binding.incarnation}>
        <ComposerCompositionContext.Provider value={composing}>
          {props.children}
        </ComposerCompositionContext.Provider>
      </DraftSurfaceIncarnationContext.Provider>
    </DraftSurfaceContext.Provider>
  );
}
