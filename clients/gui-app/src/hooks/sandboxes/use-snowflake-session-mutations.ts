import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { SnowflakeSessionOpened } from "@traycer/protocol/host/sandbox-secrets";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";

/** One Snowflake connection of one sandbox, in the sandbox's environment. */
export interface SnowflakeSessionTarget {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly route: string;
}

/**
 * How approving a separate session ended. Only a transport or sign-in failure
 * is an error (toasted); everything the flow itself reports is an outcome the
 * row words:
 *
 *  - `opened`: the session is open for this sandbox.
 *  - `unsupported`: this app cannot open a browser sign-in (web, phone).
 *  - `cancelled`: nothing came back from the browser in time, or it reported
 *    an error. Nothing was approved.
 *  - `refused`: the broker or the account said no; `code` says why.
 */
export type SnowflakeSessionOpenOutcome =
  | { readonly kind: "opened"; readonly session: SnowflakeSessionOpened }
  | { readonly kind: "unsupported" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "refused"; readonly code: string };

/**
 * Approve a separate Snowflake session on one connection of a sandbox, in the
 * person's own browser. Approve and end share the route's mutation key, so
 * the row holds both buttons while either runs. A settled attempt refreshes
 * the summary, which lists the open session.
 */
export function useSnowflakeSessionOpen(
  target: SnowflakeSessionTarget,
): UseMutationResult<SnowflakeSessionOpenOutcome, Error, void> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: sandboxMutationKeys.snowflakeSession(
      target.hostId,
      target.route,
    ),
    mutationFn: (_input: void, write: WritePress) =>
      onWritePress(
        write,
        "sandboxes.snowflakeSessions.open",
        "Couldn't approve the separate session.",
        async (): Promise<SnowflakeSessionOpenOutcome> => {
          if (binding === null) {
            throw new Error("Sign in to approve a separate session.");
          }
          const result = await binding.auth.openSnowflakeBrowserSession(
            target.environmentId,
            target.hostId,
            target.route,
          );
          switch (result.kind) {
            case "ok":
              return { kind: "opened", session: result.session };
            case "unsupported":
            case "cancelled":
              return { kind: result.kind };
            case "mismatch":
              return { kind: "refused", code: "sign_in_mismatch" };
            case "refused":
              return { kind: "refused", code: result.code };
            case "not-found":
              return { kind: "refused", code: "snowflake_route_not_found" };
            case "unauthorized":
              throw new Error("Sign in again to approve a separate session.");
            case "network-error":
              throw new Error("Couldn't reach Traycer. Try again in a moment.");
          }
        },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.grantsAll(),
      });
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't approve the separate session.");
    },
  });
}

/** End the separate session on one connection at once. */
export function useSnowflakeSessionEnd(
  target: SnowflakeSessionTarget,
): UseMutationResult<void, Error, void> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: sandboxMutationKeys.snowflakeSession(
      target.hostId,
      target.route,
    ),
    mutationFn: (_input: void, write: WritePress) =>
      onWritePress(
        write,
        "sandboxes.snowflakeSessions.end",
        "Couldn't end the separate session.",
        async (): Promise<void> => {
          if (binding === null) {
            throw new Error("Sign in to end the separate session.");
          }
          const result = await binding.auth.endSnowflakeSession(
            target.environmentId,
            target.hostId,
            target.route,
          );
          switch (result.kind) {
            case "ok":
              return;
            case "refused":
            case "not-found":
            case "network-error":
              throw new Error("Couldn't end the separate session. Try again.");
            case "unauthorized":
              throw new Error("Sign in again to end the separate session.");
          }
        },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.grantsAll(),
      });
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't end the separate session.");
    },
  });
}
