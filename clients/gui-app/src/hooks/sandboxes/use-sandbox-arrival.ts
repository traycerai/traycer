import { useEffect, useState } from "react";
import { WAKE_TIMEOUT_MS } from "@/lib/sandboxes/sandbox-wake";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";

/** How long a chat has after the session with its sandbox came, at least. */
const CHAT_AFTER_SESSION_MS = 10_000;

/**
 * How far a chat is on its way to a sandbox that came awake in this app:
 * `connecting`, or `late` when two minutes brought no session with it. `null`
 * for a sandbox not seen waking, and once the app has had its session for a
 * while and those two minutes are over: a chat an awake sandbox has dropped is
 * not kept waiting.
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
  const reached = woken?.reached ?? false;
  const [hadSessionFor, setHadSessionFor] = useState<number | null>(null);
  useEffect(() => {
    if (awakeAt === null || !reached) return;
    const timer = setTimeout(
      () => setHadSessionFor(awakeAt),
      CHAT_AFTER_SESSION_MS,
    );
    return () => clearTimeout(timer);
  }, [awakeAt, reached]);
  if (awakeAt === null) return null;
  if (overFor !== awakeAt) return "connecting";
  if (!reached) return "late";
  return hadSessionFor === awakeAt ? null : "connecting";
}

/**
 * Whether the app already had its session with the woken sandbox when this chat
 * opened: the chat then loads as on any other computer. A later wake counts
 * again.
 */
export function useReachedBeforeOpening(hostId: string): boolean {
  const woken = useWokenSandboxStore((state) => state.byHostId[hostId]);
  const reachedWake = woken?.reached === true ? woken.awakeAt : null;
  const [opened, setOpened] = useState({ hostId, reachedWake });
  if (opened.hostId !== hostId) setOpened({ hostId, reachedWake });
  return woken !== undefined && opened.reachedWake === woken.awakeAt;
}
