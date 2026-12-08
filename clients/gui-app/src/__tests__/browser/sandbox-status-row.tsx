import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { SandboxOs } from "@traycer/protocol/host/sandbox-control";
import { SegmentCard } from "@/components/chat/segments/segment-card";
import {
  SandboxStatusRow,
  SandboxStatusRowButtonsView,
} from "@/components/sandboxes/sandbox-status-row";
import {
  sandboxDestroyedPills,
  type SandboxCardOffer,
  type SandboxStatusPill,
  type SandboxStatusTimer,
} from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";
import "@/index.css";

/**
 * THE SANDBOX STATUS ROW AT BOTH DENSITIES, IN EVERY STATE IT DRAWS.
 *
 * The presentational row alone, with the values a surface would hand it: the
 * card density in the chat card's frame at a phone's width, a tile's and a
 * wide tile's, and the row density in a panel. The page follows the system's
 * colour scheme, as the app does.
 */
const NOW = Date.now();
const LINUX = ["Linux", "4 vCPU", "8 GB"];
const WINDOWS = ["Windows", "8 vCPU", "16 GB"];
// Only while the idle clock runs: up, or on its way up.
const IDLE = ["Destroys itself after 45 idle min"];

// What the card offers its owner, as `sandboxCardOffer` answers for each state.
const AWAKE: SandboxCardOffer = {
  open: true,
  rest: "suspend",
  wake: null,
  destroy: true,
};
const SUSPENDED: SandboxCardOffer = {
  open: true,
  rest: null,
  wake: "resume",
  destroy: true,
};
const RESTING: SandboxCardOffer = {
  open: true,
  rest: null,
  wake: null,
  destroy: true,
};
const OPEN_ONLY: SandboxCardOffer = {
  open: true,
  rest: null,
  wake: null,
  destroy: false,
};

interface Case {
  readonly id: string;
  /** What the state is, for a reader of the page. */
  readonly caption: string;
  readonly os: SandboxOs;
  readonly name: string;
  readonly pills: readonly SandboxStatusPill[];
  readonly timer: SandboxStatusTimer | null;
  readonly details: readonly string[];
  readonly actions: SandboxCardOffer | null;
  readonly quiet: boolean;
}

const CASES: readonly Case[] = [
  {
    id: "creating",
    caption: "While it comes up",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Creating", tone: "info", dot: "pulse" }],
    timer: { since: NOW - 41_000, resolution: "seconds" },
    details: [...LINUX, ...IDLE],
    actions: OPEN_ONLY,
    quiet: false,
  },
  {
    id: "awake",
    caption: "Awake",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Awake", tone: "success", dot: "solid" }],
    timer: { since: NOW - 12 * 60_000, resolution: "minutes" },
    details: [...LINUX, ...IDLE],
    actions: AWAKE,
    quiet: false,
  },
  {
    id: "suspended",
    caption: "Suspended",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Suspended", tone: "muted", dot: "ring" }],
    timer: null,
    details: LINUX,
    actions: SUSPENDED,
    quiet: false,
  },
  {
    id: "frozen",
    caption: "Out of credits, with a long name",
    os: "windows",
    name: "a-sandbox-with-a-long-name-that-has-to-wrap-somewhere",
    pills: [
      { word: "Suspended", tone: "muted", dot: "ring" },
      { word: "Out of credits", tone: "warning", dot: "solid" },
    ],
    timer: null,
    details: WINDOWS,
    actions: RESTING,
    quiet: false,
  },
  {
    id: "stopping",
    caption: "Between two states",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Stopping", tone: "muted", dot: "pulse" }],
    timer: null,
    details: LINUX,
    actions: RESTING,
    quiet: false,
  },
  {
    id: "stopped",
    caption: "Stopped",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Stopped", tone: "muted", dot: "ring" }],
    timer: null,
    details: LINUX,
    actions: RESTING,
    quiet: false,
  },
  {
    id: "unavailable",
    caption: "The list kept its row through a failed read",
    os: "linux",
    name: "api-tests",
    pills: [{ word: "Status unavailable", tone: "muted", dot: "none" }],
    timer: null,
    details: LINUX,
    actions: null,
    quiet: false,
  },
  {
    id: "unknown",
    caption: "The list has not answered, or does not list it",
    os: "linux",
    name: "api-tests",
    pills: [],
    timer: null,
    details: LINUX,
    actions: null,
    quiet: false,
  },
  {
    id: "destroyed",
    caption: "Destroyed, with what ended it",
    os: "linux",
    name: "api-tests",
    pills: sandboxDestroyedPills(
      { cause: "burst-idle", actor: null, idleMinutes: 45 },
      null,
    ),
    timer: null,
    details: LINUX,
    actions: null,
    quiet: true,
  },
  {
    id: "failed",
    caption: "Failed after it was created",
    os: "windows",
    name: "win-build",
    pills: [{ word: "Failed", tone: "destructive", dot: "solid" }],
    timer: null,
    details: WINDOWS,
    actions: RESTING,
    quiet: true,
  },
];

function actionsOf(offer: Case["actions"], name: string): ReactNode | null {
  if (offer === null) return null;
  return (
    <SandboxStatusRowButtonsView
      name={name}
      offer={offer}
      pendingVerb={null}
      onOpen={() => undefined}
      onRest={() => undefined}
      onWake={() => undefined}
      onDestroy={() => undefined}
    />
  );
}

export function Cards(props: { readonly width: string }): ReactElement {
  return (
    <section
      data-testid={`fixture-cards-${props.width}`}
      className="flex w-full flex-col gap-2"
      style={{ maxWidth: props.width }}
    >
      <SegmentCard
        open={false}
        onOpenChange={() => undefined}
        header={<span className="truncate">Ran a neighbouring tool call</span>}
        headerAction={null}
        collapsedPreview={null}
        body={null}
        footer={null}
        tone="default"
        headerPosition="normal"
        bodyOverflow="hidden"
        headerFindUnitId={null}
        bodyFindUnitId={null}
        expandable={false}
        className={undefined}
      />
      {CASES.map((item) => (
        <div key={item.id} className="flex flex-col gap-1">
          <span className="text-ui-xs text-muted-foreground">
            {item.caption}
          </span>
          <div
            data-testid={`fixture-card-${item.id}`}
            className={cn(
              "rounded-md border border-border/40",
              item.quiet ? null : "bg-muted/30",
            )}
          >
            <SandboxStatusRow
              density="card"
              os={item.os}
              name={item.name}
              pills={item.pills}
              timer={item.timer}
              details={item.details}
              actions={actionsOf(item.actions, item.name)}
              notice={null}
              quiet={item.quiet}
              className="px-2.5 py-2.5"
              testId={undefined}
            />
          </div>
        </div>
      ))}
    </section>
  );
}

export function Panel(props: { readonly width: string }): ReactElement {
  return (
    <section
      data-testid={`fixture-panel-${props.width}`}
      className="w-full overflow-hidden rounded-lg border border-border bg-card"
      style={{ maxWidth: props.width }}
    >
      <ul className="divide-y divide-border/60">
        {CASES.filter((item) => !item.quiet).map((item) => (
          <li key={item.id}>
            <SandboxStatusRow
              density="row"
              os={item.os}
              name={item.name}
              pills={item.pills}
              timer={item.timer}
              details={item.details.slice(0, 3)}
              actions={actionsOf(item.actions, item.name)}
              notice={null}
              quiet={item.quiet}
              className="px-3 py-2"
              testId={undefined}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Fixture(): ReactElement {
  return (
    <main className="flex min-h-screen flex-col gap-6 bg-background p-4 text-foreground">
      <Cards width="22rem" />
      <Cards width="44rem" />
      <Panel width="22rem" />
      <Panel width="44rem" />
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<Fixture />);
