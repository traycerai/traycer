import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import { seededRoutingPolicy } from "@/components/settings/model-routing/routing-draft";
import { routingComputer } from "@/components/settings/model-routing/__tests__/routing-model-fixture";
import { RoutingPage } from "@/components/settings/model-routing/routing-page";
import { RoutingShell } from "@/components/settings/model-routing/routing-shell";
import type { RoutingStore } from "@/components/settings/model-routing/routing-store";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Settings ▸ Model routing in a pane sized by the window, as Settings holds it.
 * `?tiers=40` fills the list, `?loading` never answers the read and
 * `?computer` has one online to test a model on.
 */
const query = new URLSearchParams(window.location.search);
const extra = Number(query.get("tiers") ?? "0");
const seeded = seededRoutingPolicy();
const online = query.has("computer")
  ? routingComputer({ merges: true, accountsPending: 0 })
  : null;
const policy: FallbackPolicy = {
  ...seeded,
  enabled: true,
  tierGroups: [
    ...seeded.tierGroups,
    ...Array.from({ length: extra }, (_, index) => ({
      id: `tier-${String(index + 1)}`,
      candidates: Array.from({ length: 12 }, (_row, at) => ({
        harnessId: "claude" as const,
        modelFamily: `model-${String(at)}`,
        reasoningEffort: null,
      })),
    })),
  ],
};
const store: RoutingStore = {
  key: "fixture",
  read: query.has("loading")
    ? { kind: "loading" }
    : { kind: "ready", saved: { policy, revision: 1 }, readAt: 0 },
  canEdit: true,
  prepareWrite: (next) => (revision) =>
    Promise.resolve({
      kind: "saved",
      saved: { policy: next, revision: (revision ?? 0) + 1 },
    }),
  reread: () => Promise.resolve(null),
};

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <TooltipProvider>
      <SettingsSectionContext value="fallback">
        <SettingsDensityContext value="compact">
          <main
            data-testid="settings-pane"
            className="relative h-full overflow-x-hidden overflow-y-auto bg-background text-foreground"
          >
            <RoutingShell description={undefined}>
              <RoutingPage
                store={store}
                computer={{
                  client: online?.client ?? null,
                  hostId: online?.client.getActiveHostId() ?? null,
                  hostLabel: online === null ? null : "Studio",
                  canSimulate: online !== null,
                }}
                readOnlyNote={null}
                inFlightCount={0}
                unreadable={null}
              />
            </RoutingShell>
          </main>
        </SettingsDensityContext>
      </SettingsSectionContext>
    </TooltipProvider>
  </QueryClientProvider>,
);
