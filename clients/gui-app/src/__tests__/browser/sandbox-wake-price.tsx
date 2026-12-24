import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { hostChoice } from "@/components/settings/host-scope/host-choice-model";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * WHAT WAKING A SANDBOX COSTS, IN A PICKER'S ROWS.
 *
 * The real `HostChoiceList` over a computer and four sleeping sandboxes: the
 * person's own, a team's with a long name, one with no price and a free
 * Automations one. `?width` is the panel's width in pixels, `?theme=dark` draws
 * it dark. `body` keeps the last host picked in `data-picked`.
 */
const params = new URLSearchParams(window.location.search);
useSettingsStore
  .getState()
  .setTheme(params.get("theme") === "dark" ? "dark" : "light");
const WIDTH = Number(params.get("width") ?? "384");

const PRICE = { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 };

function sleeping(input: {
  readonly hostId: string;
  readonly name: string;
  readonly teamName: string | null;
  readonly kind: SandboxSummary["kind"];
  readonly priceMcPerHour: SandboxSummary["priceMcPerHour"];
}): HostScopeOption {
  const { hostId, name, teamName } = input;
  const entry = sandboxHostEntryFixture(hostId, "suspended", false);
  const team = teamName !== null;
  return hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    kind: "sandbox",
    entry: {
      ...entry,
      owner: team
        ? { kind: "team", id: "team-1", name: teamName }
        : { kind: "user", id: "user-1" },
    },
    sandbox: {
      state: "suspended",
      registryState: "suspended",
      frozen: false,
      summary: sandboxSummaryFixture({
        id: `sbx-${hostId}`,
        hostId,
        displayName: name,
        state: "suspended",
        kind: input.kind,
        priceMcPerHour: input.priceMcPerHour,
      }),
      ownerKind: team ? "team" : "user",
      teamOwned: team,
    },
  });
}

const HOSTS: readonly HostScopeOption[] = [
  hostScopeOptionFixture({ hostId: "laptop", name: "Laptop" }),
  sleeping({
    hostId: "own",
    name: "api-refactor",
    teamName: null,
    kind: "agent",
    priceMcPerHour: PRICE,
  }),
  sleeping({
    hostId: "team",
    name: "release-candidate-verification-and-nightly-benchmarks",
    teamName:
      "Acme International Platform Engineering and Developer Experience",
    kind: "agent",
    priceMcPerHour: PRICE,
  }),
  sleeping({
    hostId: "unpriced",
    name: "docs",
    teamName: null,
    kind: "agent",
    priceMcPerHour: null,
  }),
  sleeping({
    hostId: "free",
    name: "automations",
    teamName: null,
    kind: "automation",
    priceMcPerHour: null,
  }),
];

const CHOICES = HOSTS.map((host) => {
  const consequence = hostChoiceConsequence(host, "wake");
  return hostChoice(host, {
    inTask: false,
    disabled: false,
    immediate: true,
    consequence,
    mode: "wake",
  });
});

export function Fixture(): ReactElement {
  return (
    <TooltipProvider delayDuration={0}>
      <main className="bg-background p-4 text-foreground">
        <div
          data-testid="wake-price-panel"
          className="overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground"
          style={{ width: WIDTH }}
        >
          <HostChoiceList
            choices={CHOICES}
            selectedId="laptop"
            recentIds={[]}
            heading="Choose a host"
            alwaysShowSearch={false}
            onChoose={(hostId) => {
              document.body.dataset.picked = hostId;
            }}
            onDismiss={() => undefined}
            renderRow={null}
            footer={null}
            refreshControl={null}
          />
        </div>
      </main>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("sandbox wake price fixture root missing");
createRoot(root).render(<Fixture />);
