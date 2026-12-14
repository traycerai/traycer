import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import "@/lib/theme-applier";
import "@/index.css";

const HOSTS: readonly HostScopeOption[] = Array.from(
  { length: 32 },
  (_, index) => {
    const id = `picker-host-${String(index + 1).padStart(2, "0")}`;
    return hostScopeOptionFixture({
      hostId: id,
      name:
        `Remote computer ${String(index + 1).padStart(2, "0")} · ` +
        "regional build and test worker with a deliberately long identifying label ".repeat(
          2,
        ),
      isLocalMachine: false,
      isActive: index === 0,
    });
  },
);

/** A real HostSwitcher with enough long rows to force a bounded, scrollable menu. */
export function Fixture(): ReactElement {
  const [selected, setSelected] = useState<HostScopeOption>(HOSTS[0]);
  const [lastAction, setLastAction] = useState("none");

  return (
    <TooltipProvider delayDuration={0}>
      <main className="p-3">
        <div
          data-testid="host-switcher-picker-stage"
          className="w-full max-w-sm"
        >
          <HostSwitcher
            refusalByHostId={NO_HOST_OPTION_REFUSALS}
            inertExceptHostId={null}
            hosts={HOSTS}
            selected={selected}
            activeHostId="picker-host-01"
            onSelect={(hostId) => {
              const next = HOSTS.find((host) => host.hostId === hostId);
              if (next !== undefined) setSelected(next);
              setLastAction(`selected:${hostId}`);
            }}
            action={{
              kind: "manage-hosts",
              onSelect: () => setLastAction("manage-hosts"),
            }}
            surface="field"
            intent="view"
            consequence={null}
            disabled={false}
            isLoading={false}
            listsFailed={false}
            accountHasHost={false}
            onRetryLists={() => undefined}
            updateViewForHost={null}
            environmentLabelForHost={null}
            composer={null}
          />
        </div>
        <output data-testid="host-switcher-picker-last-action">
          {lastAction}
        </output>
      </main>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("host switcher picker fixture root missing");
createRoot(root).render(<Fixture />);
