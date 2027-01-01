import { createFileRoute, redirect } from "@tanstack/react-router";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { hasRestoredTabs } from "@/lib/has-restored-tabs";
import { isWebApp } from "@/lib/mobile-app";
import { whenBrowserCanvasHydrated } from "@/lib/tab-sync/browser-canvas-hydration";
import { admitsLocalPlane } from "@/stores/auth/auth-store";

export const Route = createFileRoute("/")({
  // Sends an admitted user with no restored tabs onward, to a fresh draft. In
  // Electron the stores this reads are only authoritative after the windows-bridge
  // snapshot has hydrated; `beforeLoad` runs on preload and cannot await that,
  // so a stale-empty read here may over-redirect to `/draft/new`. That is safe:
  // `DraftNewRoute` gates the actual draft creation on hydration and re-checks
  // `hasRestoredTabs()` before minting (see draft-new-route-components.tsx).
  //
  // An admitted session needs a destination even while unverified.
  // Creating a local draft requires no cloud access.
  //
  // The website can wait, and must: its strip comes from IndexedDB, so an
  // earlier answer would be "nothing restored" on every reload.
  beforeLoad: ({ context }) => {
    if (!admitsLocalPlane(context.getAuthSnapshot().status)) return;
    if (!isWebApp()) {
      leaveEmptyWindow();
      return;
    }
    return whenBrowserCanvasHydrated().then(() => {
      if (admitsLocalPlane(context.getAuthSnapshot().status))
        leaveEmptyWindow();
    });
  },
  // The tabs draw this page: see `defaultPendingMs` in `router.tsx`.
  codeSplitGroupings: [],
  pendingMs: Infinity,
  component: RootLandingPage,
});

function leaveEmptyWindow(): void {
  if (hasRestoredTabs()) return;
  redirect({ to: "/draft/new", replace: true, throw: true });
}
