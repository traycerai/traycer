import { useEffect, useRef } from "react";
import { useQuery, queryOptions } from "@tanstack/react-query";
import type { SandboxBooking } from "@traycer/protocol/host/sandbox-booking";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxList } from "./use-sandbox-list-query";

/** The composer only needs assigned bookings. Setup also needs the current free offers. */
export function useSandboxBookings(
  environmentId: string | null,
  payer: SandboxBooking["payer"] | null,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  const list = useSandboxList(false);
  const enabled = !!(
    auth &&
    userId &&
    environmentId &&
    list.isSuccess &&
    list.data
  );
  const rows = useQuery(
    queryOptions({
      queryKey: sandboxQueryKeys.bookings(auth, userId, environmentId, payer),
      meta: signInReadMeta(userId, null),
      enabled,
      retry: false,
      gcTime: 0,
      queryFn: async () => {
        if (!auth || !environmentId) return null;
        const [result, available] = await Promise.all([
          auth.getSandboxBookings(environmentId),
          payer ? auth.getSandboxBookingOffers(environmentId) : null,
        ]);
        if (result.kind !== "ok" || (available && available.kind !== "ok"))
          return null;
        return { bookings: result.bookings, offers: available?.offers };
      },
    }),
  );
  // Refresh even if the sandbox list is structurally unchanged. A booking may
  // have become reusable or renewed while the page was already open.
  const { refetch } = rows;
  const lastUpdate = useRef(list.dataUpdatedAt);
  useEffect(() => {
    const changed = lastUpdate.current !== list.dataUpdatedAt;
    lastUpdate.current = list.dataUpdatedAt;
    if (enabled && changed) void refetch({ cancelRefetch: false });
  }, [list.dataUpdatedAt, enabled, refetch]);
  return { list, rows };
}
