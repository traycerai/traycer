import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotAllPlacesQuery } from "@/hooks/bot-connectors/use-bot-places";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { cn } from "@/lib/utils";
import { ListeningLevelSelect } from "./listening-level-select";
import { fullRowName } from "./listening-names";
import { PlacesStatus } from "./places-status";

export type PlaceLevelLines = ReadonlyMap<
  string,
  {
    readonly name: string;
    readonly select: ReactNode;
  }
>;

/**
 * These panels already have rows for some projects. Keep the controls keyed
 * by place so a panel can put them beside those names and list only the rest.
 * The first page of "all" includes places nobody has set yet.
 */
export function usePlaceLevelLines(
  bot: ConnectorBotKey,
  provider: "github" | "gitlab" | "jira" | "linear",
  locked: boolean,
  /** Places already shown (null while loading), or which places to include. */
  selection: ReadonlySet<string> | null | ((row: ConnectorPlaceRow) => boolean),
) {
  const enabled = selection !== null;
  const shown = typeof selection === "function" ? null : selection;
  const read = useBotAllPlacesQuery(bot, provider, null, enabled);
  useRefetchOnWindowFocus(() => (enabled ? read.refetch() : Promise.resolve()));
  const page = enabled ? read.data?.pages[0] : undefined;
  const offered = page?.levels.place ?? [];
  const rows =
    offered.length > 1 || offered.includes("off") ? (page?.places ?? []) : [];
  const lines: PlaceLevelLines = new Map(
    rows
      .filter(
        (row) =>
          row.thread === null &&
          row.kind !== "direct" &&
          (typeof selection !== "function" || selection(row)),
      )
      .map((row) => [
        row.place,
        {
          name: fullRowName(row, provider),
          select: (
            <ListeningLevelSelect
              bot={bot}
              provider={provider}
              installKey={null}
              mentionsOnly={false}
              row={row}
              offered={offered}
              locked={locked || page?.canEdit === false}
            />
          ),
        },
      ]),
  );
  const failure =
    enabled &&
    page === undefined &&
    read.isError &&
    isBotConnectorOutage(read.error) ? (
      <PlacesStatus
        failed
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    ) : null;
  const inset = provider === "gitlab" || provider === "jira";
  const others = [...lines].map(([place, { name, select }]) =>
    shown?.has(place) ? null : (
      <li
        key={place}
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-2.5 py-2.5 text-ui-sm",
          inset && "px-3.5",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {select}
      </li>
    ),
  );
  return { lines, page, failure, others };
}
