import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/** "Try again" on one widget: reads again, dialing its computer if it left. */
export function retryDashboardRead(
  hostId: string,
  refetch: () => Promise<unknown>,
): void {
  if (showHostUpdateNeededForGesture(hostId)) return;
  redialHostForRetry(hostId);
  void refetch();
}
