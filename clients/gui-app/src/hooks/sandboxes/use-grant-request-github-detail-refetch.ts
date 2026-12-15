import { useEffect } from "react";
import type { SecretRequestDetailRefetch } from "@/hooks/sandboxes/use-secret-request-detail-query";

/**
 * Re-reads the request when the app regains focus while the person may be
 * coming back from GitHub setup: on the GitHub check, or after they opened
 * setup from the request. The fresh read is what shows the saved connection
 * (and its acknowledge action) or the next repair step.
 */
export function useGrantRequestGithubDetailRefetch(input: {
  readonly enabled: boolean;
  readonly refetch: SecretRequestDetailRefetch;
}): void {
  const { enabled, refetch } = input;
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const refetchDetail = (): void => {
      void refetch(undefined);
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") {
        refetchDetail();
      }
    };
    window.addEventListener("focus", refetchDetail);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", refetchDetail);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, refetch]);
}
