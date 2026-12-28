import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { sandboxQueryKeys } from "@/lib/query-keys";

/** Billing may have changed the balance while the picker was closed or
 * the person was away in another window. Keep an outstanding read. */
export function useRefreshPickerBalances(): void {
  const client = useQueryClient();
  useEffect(() => {
    function refresh() {
      if (document.visibilityState === "hidden") return;
      void client.invalidateQueries(
        { queryKey: sandboxQueryKeys.teamBalances() },
        { cancelRefetch: false },
      );
    }
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [client]);
}
