import { useAuthStore } from "./auth-store";

// Auth notifications are synchronous, including transitions React may coalesce.
let generation = 0;
let tracking = false;
let profile: string | null = null;
let context: string | null = null;

/**
 * Starts counting viewer changes with the first reader, not at import:
 * generations are only compared with one another, so none read before can
 * miss a change. Each reader starts it before subscribing to the auth store
 * itself, so this listener runs ahead of theirs.
 */
function track(): void {
  if (tracking) return;
  tracking = true;
  const state = useAuthStore.getState();
  profile = state.profile?.userId ?? null;
  context = state.contextMetadata?.userId ?? null;
  useAuthStore.subscribe((next) => {
    const nextProfile = next.profile?.userId ?? null;
    const nextContext = next.contextMetadata?.userId ?? null;
    if (profile === nextProfile && context === nextContext) return;
    profile = nextProfile;
    context = nextContext;
    generation += 1;
  });
}

export function currentViewerGeneration(): number {
  track();
  return generation;
}

export function subscribeViewerGeneration(listener: () => void): () => void {
  track();
  let observed = generation;
  return useAuthStore.subscribe(() => {
    if (observed === generation) return;
    observed = generation;
    listener();
  });
}
