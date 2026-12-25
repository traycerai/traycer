import { deferredComponent } from "@/lib/deferred-component";

// Deferred rather than `lazy`: a Send shows its task in the frame after the
// press, which a Suspense fallback would hold back. A Start Page's module
// carries this code and loads it here (`landing-draft-surface.tsx`), so once a
// draft can be sent the task renders in the commit that mounts it.
export const epicSurface = deferredComponent(() =>
  import("@/components/epic-tabs/epic-surface").then(
    (module) => module.EpicSurface,
  ),
);

// Deferred rather than `lazy`: once the idle warm-up has loaded them
// (`lib/warm-route-chunks.ts`), a Start Page renders in the commit that opens
// it, with no Suspense fallback and no reveal throttle.
export const landingDraftSurface = deferredComponent(() =>
  import("@/components/home/landing-draft-surface").then(
    (module) => module.LandingDraftSurface,
  ),
);

export const draftSurfaceProvider = deferredComponent(() =>
  import("@/providers/draft-surface-provider").then(
    (module) => module.DraftSurfaceProvider,
  ),
);
