/* oxlint-disable react/only-export-components -- Browser fixture keeps its component with the page that renders it. */
import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  EditingScope,
  HostScopeDropdown,
} from "@/components/settings/environment/configuration-scope-panel";
import type { EnvironmentOverrideHost } from "@/components/settings/environment/environment-host-controls-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { WorktreesPanelShell } from "@/components/settings/panels/worktrees-panel-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/** The configuration scope control and the Worktrees header share the same two computers. */

const LONG_NAME = "build-remote-vm.asia-south2-b.c.vivid-spot-418405.internal";

function host(hostId: string, name: string): EnvironmentOverrideHost {
  return {
    hostId,
    name,
    shortId: hostId,
    duplicateName: false,
    displayName: name,
    kind: "computer",
    isThisComputer: false,
    os: "linux",
    statusLabel: "",
  };
}

const HOSTS = [host("studio", "Studio"), host("remote", LONG_NAME)];

function Controls(): ReactNode {
  const [hostId, setHostId] = useState<string | null>(null);
  const chosen = HOSTS.find((entry) => entry.hostId === hostId) ?? null;
  return (
    <TooltipProvider>
      <main className="p-6">
        <EditingScope
          shared={chosen === null}
          hostName={chosen?.displayName ?? null}
          onEnvironment={() => setHostId(null)}
        >
          <HostScopeDropdown
            label={
              chosen === null ? "Choose host" : `Host: ${chosen.displayName}`
            }
            selectedHostId={hostId}
            hosts={HOSTS}
            os={null}
            onChoose={setHostId}
          />
        </EditingScope>
      </main>
    </TooltipProvider>
  );
}

const computers = HOSTS.map(({ hostId, name }) =>
  hostScopeOptionFixture({ hostId, name, isLocalMachine: hostId === "studio" }),
);

function Worktrees(): ReactNode {
  const [hostId, setHostId] = useState("studio");
  const scope = hostScopeFixture({
    hosts: computers,
    host: computers.find((computer) => computer.hostId === hostId) ?? null,
    setHostId,
  });
  return (
    <TooltipProvider>
      <WorktreesPanelShell scope={scope}>Inventory</WorktreesPanelShell>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
const router = createRouter({
  history: createMemoryHistory({ initialEntries: ["/"] }),
  routeTree: createRootRoute({
    component: new URLSearchParams(window.location.search).has("worktrees")
      ? Worktrees
      : Controls,
  }),
});
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
