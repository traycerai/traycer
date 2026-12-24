import { useState, type ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { Button } from "@/components/ui/button";
import { useSandboxDetails } from "@/hooks/sandboxes/use-sandbox-details";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import { SHOW_LESS } from "@/lib/sandboxes/sandbox-strings";

const EVENTS_SHOWN = 4;

/** What happened to a sandbox: its last operation if that failed, then its history, newest first. */
export function SandboxActivityGroup(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const { entry, failure } = useSandboxDetails(props.summary);
  const [showsAll, setShowsAll] = useState(false);
  const events = entry.history.toReversed();
  const earlier = events.length - EVENTS_SHOWN;
  if (failure === null && events.length === 0) return null;
  return (
    <SettingsGroup
      group={HOST_OVERVIEW.definitions.sandboxActivity}
      showTitle
      tone="default"
      dataTestId="host-overview-sandbox-activity"
      fill={false}
    >
      <div className="flex min-w-0 flex-col items-start gap-2 px-5 py-4">
        <ol className="grid w-full list-none grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 p-0 text-ui-xs">
          {failure === null ? null : (
            <li
              className="col-span-full space-y-1 pb-1 wrap-anywhere"
              data-testid="sandbox-activity-operation-failure"
            >
              {failure.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </li>
          )}
          {(showsAll ? events : events.slice(0, EVENTS_SHOWN)).map((event) => (
            <li
              key={`${event.at}:${event.label}:${event.value}`}
              className="col-span-full grid grid-cols-subgrid"
            >
              <span className="text-muted-foreground tabular-nums">
                {event.at === null ? null : formatSandboxDate(event.at, true)}
              </span>
              <span className="wrap-anywhere">
                {[event.label, event.value].filter(Boolean).join(" ")}
              </span>
            </li>
          ))}
        </ol>
        {earlier <= 0 ? null : (
          <Button
            type="button"
            variant="muted"
            size="xs"
            aria-expanded={showsAll}
            onClick={() => setShowsAll(!showsAll)}
          >
            {showsAll ? SHOW_LESS : `Show ${earlier} earlier`}
          </Button>
        )}
      </div>
    </SettingsGroup>
  );
}
