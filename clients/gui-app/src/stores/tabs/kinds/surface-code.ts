import { deferredComponent } from "@/lib/deferred-component";

// The layer above every task that draws its chats. `TopLevelTabHost` mounts it
// as soon as its code is here, and never takes it down.
export const hostedChatSurfaces = deferredComponent(
  () =>
    import("@/components/epic-canvas/surface-host/hosted-chat-surfaces").then(
      (module) => module.HostedChatSurfaces,
    ),
  null,
);

// Deferred rather than `lazy`: a Send shows its task in the frame after the
// press, which a Suspense fallback would hold back. A Start Page's module
// carries this code and loads it here (`landing-draft-surface.tsx`), so once a
// draft can be sent the task renders in the commit that mounts it.
//
// It is there only once the layer that draws its chats is there too, on every
// road to a task: a task never shows an empty tile, and there is one loading
// sign for both.
export const epicSurface = deferredComponent(
  () =>
    Promise.all([
      import("@/components/epic-tabs/epic-surface"),
      hostedChatSurfaces.preload(),
    ]).then(([module]) => module.EpicSurface),
  null,
);

// Deferred rather than `lazy`: once the idle warm-up has loaded them
// (`lib/warm-route-chunks.ts`), a Start Page renders in the commit that opens
// it, with no Suspense fallback and no reveal throttle.
export const landingDraftSurface = deferredComponent(
  () =>
    import("@/components/home/landing-draft-surface").then(
      (module) => module.LandingDraftSurface,
    ),
  null,
);

export const draftSurfaceProvider = deferredComponent(
  () =>
    import("@/providers/draft-surface-provider").then(
      (module) => module.DraftSurfaceProvider,
    ),
  null,
);
