import { useEffect, useState } from "react";
import { WAKE_TIMEOUT_MS } from "@/lib/sandboxes/sandbox-wake";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";

/**
 * How far a chat is on its way to a sandbox that came awake in this app:
 * `connecting`, or `late` when two minutes brought no session with it. `null`
 * for a sandbox not seen waking, and once the app has had its session and those
 * two minutes are over: a chat an awake sandbox has dropped is not kept waiting.
 */
export type SandboxArrival = "connecting" | "late" | null;

export function useSandboxArrival(hostId: string): SandboxArrival {
  const woken = useWokenSandboxStore((state) => state.byHostId[hostId]);
  const awakeAt = woken?.awakeAt ?? null;
  // Counted from here on: a chat opened long after a wake tries first now.
  const [overFor, setOverFor] = useState<number | null>(null);
  useEffect(() => {
    if (awakeAt === null) return;
    const timer = setTimeout(() => setOverFor(awakeAt), WAKE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [awakeAt]);
  if (woken === undefined || awakeAt === null) return null;
  if (overFor !== awakeAt) return "connecting";
  return woken.reached ? null : "late";
}
