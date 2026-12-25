import { useMemo, useSyncExternalStore } from "react";
import {
  HOST_HEALTH_WORD,
  type HostHealth,
} from "@/components/layout/tabs/side-strip/side-strip-host-health";
import { hostListedOffline } from "@/components/settings/host-scope/host-scope-status";
import { hostDirectory } from "../../live/directory/hosts";
import { useConnection } from "./ConnectionStrip";
import { useFrame } from "./frame-context";

const NO_WATCH = () => () => undefined;

/**
 * Why a computer's own tasks cannot be read now, in a word, or null while they
 * can. Its group stays in the list, so the tasks read as not answered rather
 * than gone.
 */
export function useHostWord(hostId: string | null): string | null {
  const { computer, hostId: servingId, trouble } = useFrame();
  const { state } = useConnection(computer);
  const directory = useMemo(
    () =>
      hostId !== null && computer?.remote ? hostDirectory(computer) : null,
    [hostId, computer],
  );
  const away = useSyncExternalStore(
    directory?.subscribe ?? NO_WATCH,
    () =>
      directory
        ?.getSnapshot()
        .hosts.some(
          (host) => host.hostId === hostId && hostListedOffline(host),
        ) ?? false,
  );
  if (hostId === null) return null;
  const health: HostHealth =
    hostId !== servingId
      ? away
        ? "down"
        : "unknown"
      : trouble || state === "lost"
        ? "down"
        : state === "reconnecting"
          ? "pending"
          : "ready";
  return health === "down" || health === "pending"
    ? HOST_HEALTH_WORD[health]
    : null;
}
