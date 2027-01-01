import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/index";
import {
  sandboxFreezeOf,
  TERMINAL_VERDICT_TTL_MS,
} from "@/lib/host/host-messenger";

/** The fatal a frozen sandbox's attach grant ends a session with. */
const SANDBOX_FROZEN_FATAL = "SANDBOX_FROZEN";

type Park = "none" | "unconfirmed" | "confirmed";

export interface FrozenSandboxRebuildPark {
  /**
   * Called by a stream owner whose client just closed, with
   * {@link terminalFatalCodeOf} that client: `true` parks the rebuild (the close was a frozen
   * sandbox's refusal, which a fresh session would only repeat), `false`
   * leaves the owner to rebuild as for any other close.
   */
  readonly parkIfFrozen: (terminalFatalCode: string | null) => boolean;
  /**
   * Counts the parks that ended. The owner's build effect depends on it, so
   * an end rebuilds once, as its own rebuild nonce does.
   */
  readonly releases: number;
}

type SandboxFreeze = "frozen" | "thawed" | "gone";

/**
 * A stream client's terminal fatal code. Only a remote session carries one: a
 * frozen sandbox is always reached over the relay, and a local client's close
 * is never a refusal.
 */
export function terminalFatalCodeOf<
  Registry extends VersionedStreamRpcRegistry,
>(client: IHostStreamClient<Registry>): string | null {
  return client instanceof RemoteStreamClient
    ? client.getTerminalFatalCode()
    : null;
}

const noSubscription = (): (() => void) => () => undefined;

/**
 * `sandboxFreezeOf` for `hostId`'s row, read through the connection registry
 * rather than `useHostDirectoryEntry`, for an owner that renders with no
 * runtime binding (`HostStreamProvider`).
 */
export function useRegistrySandboxFreeze(hostId: string | null): SandboxFreeze {
  const subscribe = useCallback(
    (listener: () => void) =>
      hostId === null
        ? noSubscription()
        : subscribeHostRowChanged(hostId, listener),
    [hostId],
  );
  const readFreeze = useCallback(
    () =>
      sandboxFreezeOf(hostId === null ? null : readHostDirectoryEntry(hostId)),
    [hostId],
  );
  return useSyncExternalStore(subscribe, readFreeze, readFreeze);
}

/**
 * Stream owners bypass the unary verdict cache. Park after SANDBOX_FROZEN
 * to avoid requesting another refused grant on every backoff.
 * The host list may predate the freeze. Wait for sandboxFreezeOf to show
 * frozen after parking, then thawed or gone. If the list never confirms
 * the freeze, use the unary verdict TTL. Count one release either way.
 */
export function useFrozenSandboxRebuildPark(
  freeze: SandboxFreeze,
): FrozenSandboxRebuildPark {
  const [park, setPark] = useState<Park>("none");
  const [releases, setReleases] = useState(0);

  // Moved while rendering, from the row this render reads.
  if (park === "unconfirmed" && freeze === "frozen") {
    setPark("confirmed");
  } else if (park === "confirmed" && freeze !== "frozen") {
    setPark("none");
    setReleases((count) => count + 1);
  }

  useEffect(() => {
    if (park !== "unconfirmed") return;
    const timer = window.setTimeout(() => {
      setPark("none");
      setReleases((count) => count + 1);
    }, TERMINAL_VERDICT_TTL_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [park]);

  const parkIfFrozen = useCallback(
    (terminalFatalCode: string | null): boolean => {
      if (terminalFatalCode !== SANDBOX_FROZEN_FATAL) return false;
      setPark("unconfirmed");
      return true;
    },
    [],
  );

  return { parkIfFrozen, releases };
}
