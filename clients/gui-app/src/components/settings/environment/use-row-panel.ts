import { useState } from "react";
import { listedBots, type ConnectorBots } from "./connector-list-model";

/**
 * What is open under a connector's row. While its bots are read again, or
 * couldn't be, their list stays as `last` has it. A list whose bots left closes
 * and doesn't open again by itself when some return.
 */
export function useRowPanel(usedBy: ConnectorBots, last: ConnectorBots) {
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  const listed = open === "bots" ? listedBots(last) : null;
  if (open === "bots" && listed === null) setOpen(null);
  return {
    open,
    setOpen,
    /** The bots to list. Null unless they are open. */
    listed,
    /** What the row says of its bots: the same as the list while that is open. */
    usedBy: listed ?? usedBy,
  };
}
