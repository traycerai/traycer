import { useState } from "react";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { listedBots, type ConnectorBots } from "./connector-list-model";

/**
 * What is open under a connector's row. A list whose bots left doesn't open
 * again by itself when some return.
 */
export function useRowPanel(usedBy: ConnectorBots) {
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  if (open === "bots" && listedBots(usedBy) === null) setOpen(null);
  return [open, setOpen] as const;
}

/**
 * While who uses a connector is read again, what was last read stands: an open
 * list of its bots, and the focus in it, stay.
 */
export function useLastUsage(usage: ConnectorUsageRead): ConnectorUsageRead {
  const [last, setLast] = useState(usage);
  if (usage !== "loading" && usage !== last) setLast(usage);
  return usage === "loading" ? last : usage;
}
