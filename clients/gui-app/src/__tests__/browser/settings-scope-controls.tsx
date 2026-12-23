/* oxlint-disable react/only-export-components -- Browser fixture keeps its component with the page that renders it. */
import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  EditingScope,
  HostScopeDropdown,
} from "@/components/settings/environment/configuration-scope-panel";
import type { EnvironmentOverrideHost } from "@/components/settings/environment/environment-host-controls-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

/** The Environment / host switcher at the top of Providers and Variables & shells. */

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

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<Controls />);
