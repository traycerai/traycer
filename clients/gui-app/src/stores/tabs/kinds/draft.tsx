import { LayersPlus } from "lucide-react";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import { landingDraftDisplayTitle } from "@/lib/composer/landing-draft-title";
import { draftRoute, draftPathname } from "@/lib/routes";
import { draftTabIntent } from "@/lib/tab-navigation/intents";
import type { TabKindModule } from "@/stores/tabs/types";
import { TAB_KIND_SPLIT_ELIGIBILITY } from "@/stores/tabs/tab-kind-policy";
import { deferredComponent } from "@/lib/deferred-component";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";

// Deferred rather than `lazy`: once the idle warm-up has loaded them
// (`lib/warm-route-chunks.ts`), a Start Page renders in the commit that opens
// it, with no Suspense fallback and no reveal throttle. A Start Page loads with
// the task surface its Send opens, so its Send can be pressed only once that
// task can draw in the frame after the press.
const landingDraftSurface = deferredComponent(() =>
  import("@/components/home/landing-draft-surface").then((module) =>
    preloadEpicSurface().then(() => module.LandingDraftSurface),
  ),
);

const draftSurfaceProvider = deferredComponent(() =>
  import("@/providers/draft-surface-provider").then(
    (module) => module.DraftSurfaceProvider,
  ),
);

export const preloadLandingDraftSurface = landingDraftSurface.preload;
export const preloadDraftSurfaceProvider = draftSurfaceProvider.preload;

/**
 * Module for `kind: "draft"` tabs. Each draft has its own
 * deep-linkable URL (`/draft/{draftId}`), so active highlighting
 * comes from URL matching - no `activeDraftId` cross-store read
 * needed at the strip level. The display `name` is derived at build
 * time from the draft content's first line (cheap - content is
 * hash-only, no base64); empty derived text (e.g. image-only draft)
 * → fallback label "New task".
 */
export const draftTabModule: TabKindModule<"draft", LandingDraftTab> = {
  kind: "draft",
  build: (source) => ({
    kind: "draft",
    id: source.id,
    route: draftPathname(source.id),
    name: landingDraftDisplayTitle(source.content),
    icon: LayersPlus,
    canDuplicate: false,
    canOpenInNewWindow: true,
    appearance: null,
  }),
  descriptor: {
    kind: "draft",
    surface: {
      render: (tab) => renderDraftSurface(tab.id),
      canonicalRoute: (tab) => tab.route,
      splitEligibility: TAB_KIND_SPLIT_ELIGIBILITY.draft,
      duplication: "forbidden",
      singleton: "per-instance",
      newWindow: "move",
      readinessScope: "default-host",
      durableState: { owner: "landing-draft", eviction: "reconstruct" },
    },
    duplicate: () => null,
    resolveIntent: (tab) => draftTabIntent(tab.id),
    routeOptions: (intent) => draftRoute(intent.draftId),
    activate: (intent) => {
      useLandingDraftStore.getState().setActiveDraft(intent.draftId);
    },
    requestClose: (tab, close) => {
      close({ kind: "draft", id: tab.id });
    },
    requiresCloseConfirm: () => false,
    openInNewWindow: (tab, deps) => {
      deps.draftFlow.requestOpenInNewWindow({ draftId: tab.id });
    },
    matchesPath: (tab, pathname) => pathname === tab.route,
  },
};

function renderDraftSurface(draftId: string) {
  // A mount ahead of the warm-up loads both halves at once rather than the
  // surface only after the provider; a failed load reaches the boundary
  // through the surface's own render.
  landingDraftSurface.preload().catch(() => undefined);
  const DraftSurfaceProvider = draftSurfaceProvider.Component;
  const LandingDraftSurface = landingDraftSurface.Component;
  return (
    <DraftSurfaceProvider draftId={draftId}>
      <LandingDraftSurface />
    </DraftSurfaceProvider>
  );
}
