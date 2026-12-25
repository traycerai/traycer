import { useState } from "react";
import type { ConnectorBots } from "./connector-list-model";

/**
 * What is open under a connector's row. A list whose bots left doesn't open
 * again by itself when some return.
 */
export function useRowPanel(bots: ConnectorBots) {
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  if (open === "bots" && !Array.isArray(bots)) setOpen(null);
  return [open, setOpen] as const;
}
