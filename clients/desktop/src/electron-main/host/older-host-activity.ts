import { z } from "zod";
import type { OlderHostActivity } from "@traycer-clients/shared/platform/runner-host";
import { isCurrentHostWebsocketUrl } from "./host-endpoint-reachability";

const count = z.number().int().nonnegative();
const report = z.object({
  busy: z.literal(true),
  breakdown: z.object({
    workingAgents: z.array(
      z.object({ epicId: z.string().min(1), agentId: z.string().min(1) }),
    ),
    activeTerminalAgents: count,
    busyTerminals: count,
    pendingCreates: count,
  }),
});

/**
 * Display only. A failed probe cannot tell us what is running, even
 * though the restart gate treats that failure as busy. The older host
 * supplies no terminal IDs, and terminalsInUse includes idle shells.
 */
export async function readOlderHostActivity(
  websocketUrl: string,
): Promise<OlderHostActivity | "idle" | null> {
  if (!isCurrentHostWebsocketUrl(websocketUrl)) return null;
  try {
    const response = await fetch(
      `http://${new URL(websocketUrl).host}/activity`,
      {
        signal: AbortSignal.timeout(1000),
        redirect: "error",
      },
    );
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "busy" in body &&
      body.busy === false
    )
      return "idle";
    const result = report.safeParse(body);
    if (!result.success) return null;
    const work = result.data.breakdown;
    if (
      !work.workingAgents.length &&
      !work.activeTerminalAgents &&
      !work.busyTerminals
    )
      return null;
    return work;
  } catch {
    return null;
  }
}
