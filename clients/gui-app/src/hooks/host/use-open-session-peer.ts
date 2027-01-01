import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { openSessionScope } from "@/lib/host/transport-key";

/** What open work on a computer is bound to: its row, and whose work it is. */
export function useOpenSessionPeer(
  live: HostDirectoryEntry | null,
  userId: string | null,
): {
  readonly entry: HostDirectoryEntry | null;
  readonly scope: string | null;
  readonly access: number | null;
} {
  const entry = useHeldHostEntry(live, userId);
  return {
    entry,
    scope: openSessionScope(entry, userId),
    access: entry?.access ?? null,
  };
}
