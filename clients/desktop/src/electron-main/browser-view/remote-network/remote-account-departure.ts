import { retireRemoteSessionsExcept } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { describeLogError, log } from "../../app/logger";

export interface RemoteAccountDepartureDeps {
  /** Main's verified account: the only one a remote network may serve. */
  readonly verifiedUserId: () => string | null;
  /**
   * The account the auth session names: `null` signed out, `undefined` while
   * it names none yet. Only a named account is a departure of the others; a
   * session main has merely not verified yet removes nothing.
   */
  readonly namedAccountId: () => string | null | undefined;
  readonly endNetworksExcept: (userId: string | null) => void;
  /** Deletes every remote partition not owned by `accountId` (all for `null`). */
  readonly removePartitionsNotOwnedBy: (
    accountId: string | null,
  ) => Promise<void>;
}

/**
 * What an auth change does to the real tabs' remote computers. A network
 * belongs to main's verified account, so any other state ends it. A real
 * departure - a sign-out, or another account - also takes what the departed
 * account left behind: its remote partitions, and main's relay sessions to
 * its computers.
 *
 * The sessions have to be closed here, not merely released. Ending a network
 * and tearing down the jar stream each let go of their view, but the shared
 * cache keeps a released session connected through its keep-warm linger, so
 * a sign-out would otherwise leave one relay socket per computer open for
 * that window. The renderer retires its own cache on the same boundary; main
 * has a cache of its own.
 */
export function followRemoteAccount(deps: RemoteAccountDepartureDeps): void {
  deps.endNetworksExcept(deps.verifiedUserId());
  const accountId = deps.namedAccountId();
  if (accountId === undefined) return;
  const retiredHostIds = retireRemoteSessionsExcept(accountId);
  if (retiredHostIds.length > 0) {
    log.info("[remote-network] closed a departed account's remote sessions", {
      hostIds: retiredHostIds,
    });
  }
  void deps.removePartitionsNotOwnedBy(accountId).catch((error: unknown) => {
    log.warn(
      "[remote-network] removing a departed account's partitions failed",
      {
        error: describeLogError(error),
      },
    );
  });
}
