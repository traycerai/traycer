import type { ReactNode } from "react";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { UnreadServiceRow } from "./unread-service-row";
import type { AddableService } from "./add-services";
import { LinearChannelRow, type LinearChannelArgs } from "./linear-row";

type LinearChannel =
  | { readonly provider: "linear"; readonly row: ReactNode }
  | AddableService;

export function linearChannel(args: LinearChannelArgs): LinearChannel | null {
  const { app, sandboxRemoved, disabled } = args;
  const { query, busy, allowed, press } = app;
  const { data } = query;
  if (data === undefined || query.isError) {
    if (!query.isError || !isBotConnectorOutage(query.error)) return null;
    return {
      provider: "linear",
      row: (
        <UnreadServiceRow
          provider="linear"
          fetching={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ),
    };
  }
  if (data.state === "unavailable") return null;
  if (
    data.state === "none" ||
    (data.state === "service" && data.ref === null)
  ) {
    if (sandboxRemoved || !allowed("connect")) return null;
    return {
      provider: "linear",
      disabled: disabled || busy,
      onPress:
        data.state === "service" ? args.onConnect : () => press("connect"),
    };
  }
  return { provider: "linear", row: <LinearChannelRow {...args} row={data} /> };
}
