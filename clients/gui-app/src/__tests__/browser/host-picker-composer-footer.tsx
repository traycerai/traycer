import { QueryClientProvider } from "@tanstack/react-query";
import { createPageQueryClient } from "./page-query-client";
import { CurrentDraftTarget } from "@/components/environments/draft-destination";
import { TaskDestination } from "@/components/environments/task-destination";
import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

const HOSTS = [
  hostScopeOptionFixture({
    hostId: "pro",
    name: "Pro",
    isLocalMachine: true,
    isActive: false,
  }),
  hostScopeOptionFixture({
    hostId: "air",
    name: "Air",
    isLocalMachine: false,
    isActive: false,
  }),
  ...Array.from({ length: 6 }, (_, index) =>
    hostScopeOptionFixture({
      hostId: `build-${String(index)}`,
      name: `Build computer ${String(index + 1)}`,
      isLocalMachine: false,
      isActive: false,
    }),
  ),
];

function DraftPicker() {
  const [side, choose] = useState("East");
  const choices = ["East", "West"].map(
    (id) =>
      ({
        id,
        name: "Production North America " + id,
        owner: "platform-engineering",
        ownerId: "platform",
        isDefault: false,
        ownerCount: 3,
        personal: false,
        everyone: true,
        role: "Editor",
        generation: "1",
        capabilities: ["createWork"],
      }) as const,
  );
  const home = choices[side === "East" ? 0 : 1];
  return (
    <CurrentDraftTarget
      value={{
        choices,
        choose,
        preview: {
          home,
          computer: "",
          payer: null,
          previous: null,
          readers: "everyone",
          sandbox: null,
          refusal: null,
        },
      }}
    >
      <main className="flex w-full flex-wrap items-center gap-2 overflow-hidden p-3">
        <TaskDestination disabled={false} />
      </main>
    </CurrentDraftTarget>
  );
}

/**
 * The composer's host chip with a shortlist, the browse row and the whole
 * footer: two sandbox configurations, the new-sandbox offer and its gear,
 * Connect a computer and the manage link. `browser-tests/host-switcher-staged-gear.spec.ts` checks
 * that every row of the popup shares one icon column and one text column.
 */
export function Fixture(): ReactElement {
  const teamName =
    new URLSearchParams(window.location.search).get("team") ?? "Acme";
  return (
    <TooltipProvider delayDuration={0}>
      <main className="p-3">
        <HostSwitcher
          refusalByHostId={NO_HOST_OPTION_REFUSALS}
          inertExceptHostId={null}
          hosts={HOSTS}
          selected={HOSTS[0]}
          onSelect={() => undefined}
          action={null}
          surface="inline"
          intent="pin"
          consequence={null}
          disabled={false}
          isLoading={false}
          listsFailed={false}
          accountHasHost={false}
          onRetryLists={() => undefined}
          updateViewForHost={null}
          environmentLabelForHost={null}
          composer={{
            inThisTask: null,
            subLinesFor: () => [],
            tagFor: () => null,
            newRows: [
              {
                configurationKey: "team:acme",
                label: `New ${teamName} sandbox`,
                subLine: `Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44 an hour while awake · uses ${teamName}'s credits`,
                payer: `Uses ${teamName}'s credits`,
                terms: [
                  ["System", "Linux"],
                  ["Size", "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB RAM"],
                  ["While awake", "$0.14–$1.44 / hour"],
                  ["Paid from", `${teamName}'s credits`],
                ],
                configuration: { kind: "team", teamName },
                disabled: false,
              },
              {
                configurationKey: "personal",
                label: "New Personal sandbox",
                subLine: "2 vCPU · 4 GB · $0.12/h · uses your credits",
                payer: "Uses your credits",
                terms: [
                  ["Size", "2 vCPU · 4 GB RAM"],
                  ["Paid from", "Your credits"],
                ],
                configuration: { kind: "personal" },
                disabled: false,
              },
            ],
            rememberedConfigurationKey: null,
            stagedConfigurationKey: null,
            stagedLabel: null,
            stagedBusy: false,
            showConnectComputer: true,
            onPickHost: () => undefined,
            onPickNew: () => undefined,
            onOpenShape: () => undefined,
            onManage: () => undefined,
          }}
        />
      </main>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("host picker composer footer fixture root missing");
}
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    {new URLSearchParams(window.location.search).has("destination") ? (
      <DraftPicker />
    ) : (
      <Fixture />
    )}
  </QueryClientProvider>,
);
