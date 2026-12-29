import { useState } from "react";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { listedBots, type ConnectorBots } from "./connector-list-model";

/** Close a list when its last bot leaves. The person can still open “0 bots”. */
export function useRowPanel(usedBy: ConnectorBots) {
  const [open, setOpen] = useState<"bots" | "tools" | null>(null);
  const list = listedBots(usedBy);
  const empty = list !== null && list.bots.length + list.more === 0;
  const [wasEmpty, setWasEmpty] = useState(empty);
  if (empty !== wasEmpty) setWasEmpty(empty);
  if (open === "bots" && (list === null || (empty && !wasEmpty))) setOpen(null);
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
