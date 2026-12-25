import { useState } from "react";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { ConnectorBots } from "./connector-list-model";

/**
 * What is open under a connector's row. A list whose bots left doesn't open
 * again by itself when some return. One whose bots are only being read again
 * comes back with them.
 */
export function useRowPanel(bots: ConnectorBots, usage: ConnectorUsageRead) {
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  if (open === "bots" && usage !== "loading" && !Array.isArray(bots))
    setOpen(null);
  return [open, setOpen] as const;
}
