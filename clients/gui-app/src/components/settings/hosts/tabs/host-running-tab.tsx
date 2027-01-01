import { unreachedMessage } from "@/lib/host/lease-unavailability";
/**
 * Docs: see ../../SETTINGS.md (Hosts ▸ Running).
 * Update that file whenever this settings surface changes.
 */
import { useId, useState, type ReactNode } from "react";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { Search } from "lucide-react";
import { useOpenHostSession } from "@/hooks/host/use-open-host-session";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import type { HostRunningState } from "@/components/settings/hosts/tabs/host-running-state";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import { Input } from "@/components/ui/input";
import {
  hostRunningCount,
  hostRunningGroups,
  type HostRunningEntry,
} from "@/lib/host/host-running-sessions";
import type { NamedHostSession } from "@/lib/host/named-host-sessions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/** A list this short is read at a glance. */
const SEARCH_FROM = 9;

const ROW_CLASS_NAME = "flex w-full min-w-0 text-left text-ui-sm wrap-anywhere";

/** Everything open on the host, or why nothing shows. */
export function HostRunningTab(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly state: HostRunningState;
}): ReactNode {
  const { hostName, state } = props;
  if (state.kind === "reported") {
    return (
      <RunningSessions
        hostId={props.hostId}
        hostName={hostName}
        sessions={state.sessions}
      />
    );
  }
  return (
    <HostOverviewTabSections>
      {state.kind === "connecting" ? (
        <HostScopeConnecting hostName={hostName} />
      ) : (
        <NothingShown {...nothingShownWords(state, hostName)} />
      )}
    </HostOverviewTabSections>
  );
}

function nothingShownWords(
  state: Exclude<HostRunningState, { kind: "reported" | "connecting" }>,
  hostName: string,
): { readonly title: string; readonly line: string | null } {
  switch (state.kind) {
    case "resting":
      return state;
    case "unreached":
      return { title: unreachedMessage(hostName, "short"), line: null };
    case "offline":
      return {
        title: `Nothing shows while ${hostName} is offline`,
        line: null,
      };
    case "unreadable":
      return {
        title: `Couldn't read what is running on ${hostName}`,
        line: null,
      };
    case "unsupported":
      return {
        title: `Update ${hostName} to see what is running on it`,
        line: null,
      };
  }
}

function NothingShown(props: {
  readonly title: string;
  readonly line: string | null;
}): ReactNode {
  return (
    <div
      className="flex flex-col items-center gap-1 px-5 py-10 text-center text-ui-sm"
      data-testid="host-running-empty"
    >
      <p className="font-medium">{props.title}</p>
      {props.line === null ? null : (
        <p className="text-muted-foreground">{props.line}</p>
      )}
    </div>
  );
}

function RunningSessions(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly sessions: HostStatusSessions;
}): ReactNode {
  const [query, setQuery] = useState("");
  const total = hostRunningCount(props.sessions);
  const needle = query.trim().toLocaleLowerCase();
  const groups = hostRunningGroups(props.sessions);
  const matching = (
    entries: readonly HostRunningEntry[],
  ): readonly HostRunningEntry[] =>
    needle === ""
      ? entries
      : entries.filter((entry) =>
          entry.name.toLocaleLowerCase().includes(needle),
        );
  const shown = [
    { title: "Working", entries: matching(groups.working) },
    { title: "Waiting", entries: matching(groups.waiting) },
    { title: "Terminals", entries: matching(groups.terminals) },
  ].filter((group) => group.entries.length > 0);
  return (
    <HostOverviewTabSections>
      {total >= SEARCH_FROM || query !== "" ? (
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            aria-label={`Search what is running on ${props.hostName}`}
            placeholder="Search"
            className="ps-8"
            data-testid="host-running-search"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}
      {total === 0 && query === "" ? (
        <NothingShown
          title={`Nothing is running on ${props.hostName}`}
          line="Agents and terminals show here while they work."
        />
      ) : null}
      {shown.length === 0 && query !== "" ? (
        <p role="status" className="px-1 text-ui-sm text-muted-foreground">
          No matches
        </p>
      ) : null}
      {shown.map((group) => (
        <RunningGroup key={group.title} hostId={props.hostId} {...group} />
      ))}
    </HostOverviewTabSections>
  );
}

function RunningGroup(props: {
  readonly hostId: string;
  readonly title: string;
  readonly entries: readonly HostRunningEntry[];
}): ReactNode {
  const headingId = useId();
  const compact = useSettingsDensity() === "compact";
  const padding = compact ? "px-4 py-2" : "px-5 py-2.5";
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`host-running-${props.title.toLowerCase()}`}
    >
      <h3
        id={headingId}
        className={cn(
          "flex items-center gap-2 px-1 font-semibold text-ui-xs text-muted-foreground",
          compact ? "mb-1" : "mb-1.5",
        )}
      >
        {props.title}
        <span className="font-normal tabular-nums">{props.entries.length}</span>
      </h3>
      <ul className="list-none divide-y divide-border/40 overflow-clip rounded-lg border border-border/60 bg-card/40 p-0">
        {props.entries.map((entry) => (
          <li key={entry.key}>
            {entry.session === null ? (
              <span
                className={cn(ROW_CLASS_NAME, padding, "text-muted-foreground")}
              >
                {entry.name}
              </span>
            ) : (
              <RunningSessionRow
                hostId={props.hostId}
                session={entry.session}
                padding={padding}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function RunningSessionRow(props: {
  readonly hostId: string;
  readonly session: NamedHostSession;
  readonly padding: string;
}): ReactNode {
  const open = useOpenHostSession(props.session, props.hostId);
  if (open === null) {
    return (
      <span className={cn(ROW_CLASS_NAME, props.padding)}>
        {props.session.name}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={open}
      className={cn(
        ROW_CLASS_NAME,
        props.padding,
        "hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
    >
      {props.session.name}
    </button>
  );
}
