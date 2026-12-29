import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createPageQueryClient } from "./page-query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import { WhatsNewTour } from "@/components/whats-new/whats-new-tour";
import { WhatsNewDialog } from "@/routes/root-route-components";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { recordWhatsNewOpening } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import "@/index.css";

/**
 * The What's new tour, drawn by the real canvas: at launch, alone in the
 * window, and with `?over` opened again from a dialog over a page, as the
 * Settings button opens it. `?opening=new` is the one for somebody new.
 * `?notice` has a notice up that waits for an answer. `?sandboxes=closed` has
 * a server that offers no sandbox.
 */
const query = new URLSearchParams(window.location.search);
const USER_ID = "whats-new-fixture-user";

useAuthStore
  .getState()
  .setSignedIn(
    { userId: USER_ID, userName: "Fixture", email: "fixture@example.invalid" },
    { userId: USER_ID, username: "Fixture" },
    [],
  );
const queryClient = createPageQueryClient();
if (query.get("sandboxes") === "closed") {
  queryClient.setQueryData(sandboxQueryKeys.catalogueMissing(), {
    providers: [],
  });
}
recordWhatsNewOpening(
  USER_ID,
  query.get("opening") === "new" ? "new" : "from-v1",
);
useWhatsNewStore.setState({ phase: query.has("over") ? "closed" : "launch" });

export function Fixture(): ReactNode {
  const phase = useWhatsNewStore((state) => state.phase);
  const [settings, setSettings] = useState(query.has("over"));
  useEffect(() => {
    if (!query.has("notice")) return;
    toast("A notice that waits", {
      description: "It stays up until somebody answers it.",
      duration: Infinity,
    });
  }, []);
  if (phase === "launch") {
    return (
      <div className="fixed inset-0">
        <WhatsNewTour setsUp={false} />
      </div>
    );
  }
  return (
    <>
      <p>The app</p>
      <Toaster />
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Settings</DialogTitle>
          <Button
            onClick={() => useWhatsNewStore.getState().openAgain(USER_ID)}
          >
            Open the tour
          </Button>
        </DialogContent>
      </Dialog>
      {phase === "over-app" ? (
        <WhatsNewDialog>
          <WhatsNewTour setsUp={false} />
        </WhatsNewDialog>
      ) : null}
    </>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("what's new fixture root missing");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider
      router={createRouter({
        routeTree: createRootRoute({ component: Fixture }),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      })}
    />
  </QueryClientProvider>,
);
