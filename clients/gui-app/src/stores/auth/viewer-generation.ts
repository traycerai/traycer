import { useAuthStore } from "./auth-store";

// Auth notifications are synchronous, including transitions React may coalesce.
let generation = 0;
let profile = useAuthStore.getState().profile?.userId ?? null;
let context = useAuthStore.getState().contextMetadata?.userId ?? null;
useAuthStore.subscribe((state) => {
  const nextProfile = state.profile?.userId ?? null;
  const nextContext = state.contextMetadata?.userId ?? null;
  if (profile === nextProfile && context === nextContext) return;
  profile = nextProfile;
  context = nextContext;
  generation += 1;
});

export function currentViewerGeneration(): number {
  return generation;
}

export function subscribeViewerGeneration(listener: () => void): () => void {
  let observed = generation;
  return useAuthStore.subscribe(() => {
    if (observed === generation) return;
    observed = generation;
    listener();
  });
}
