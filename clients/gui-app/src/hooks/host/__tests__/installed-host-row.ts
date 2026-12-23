import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

export interface InstalledHostRow {
  /** The directory describes the host with `next` from now on. */
  readonly report: (next: HostDirectoryEntry | null) => void;
}

/**
 * Installs a connection-registry source that describes every host with one
 * row. A suite undoes it with `resetHostConnectionRegistryForTest`.
 */
export function installHostRow(
  initial: HostDirectoryEntry | null,
): InstalledHostRow {
  let row = initial;
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById: () => row,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  return {
    report: (next) => {
      row = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
