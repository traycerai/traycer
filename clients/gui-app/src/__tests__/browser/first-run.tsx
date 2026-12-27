import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { WhatsNewTour } from "@/components/whats-new/whats-new-tour";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingDue } from "@/stores/onboarding/onboarding-store";
import { recordWhatsNewOpening } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { FirstRunComputer } from "./first-run-computer";
import "@/index.css";

/**
 * The first launch on a computer that has every agent and many sessions. With
 * `?again` its owner has seen the tour, and only sets this computer up.
 */
const USER_ID = "first-run-fixture-user";
const again = new URLSearchParams(window.location.search).has("again");

useAuthStore
  .getState()
  .setSignedIn(
    { userId: USER_ID, userName: "Fixture", email: "fixture@example.invalid" },
    { userId: USER_ID, username: "Fixture" },
    [],
  );
recordWhatsNewOpening(USER_ID, "new");
useWhatsNewStore.setState({
  phase: again ? "closed" : "launch",
  userId: USER_ID,
});

export function Fixture(): ReactNode {
  const due = useOnboardingDue();
  const touring = useWhatsNewStore(({ phase }) => phase === "launch");
  if (!due && !touring) return <p>The app</p>;
  return (
    <div className="fixed inset-0">
      <WhatsNewTour setsUp={due} />
    </div>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("first launch fixture root missing");
createRoot(root).render(
  <RouterProvider
    router={createRouter({
      routeTree: createRootRoute({
        component: () => (
          <FirstRunComputer>
            <Fixture />
          </FirstRunComputer>
        ),
        notFoundComponent: () => null,
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    })}
  />,
);
