import type { HostInstance } from "@traycer-clients/shared/host-transport/released-sign-on";
import { create } from "zustand";
import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";

interface LocalConnection {
  readonly opening: () => boolean;
  readonly canProvision: boolean;
}

interface CredentialReport {
  readonly state: HostCredentialState;
  /** Legacy sockets don't report whether a handoff is possible. */
  readonly connection: LocalConnection | null;
}

interface HostCredentialStatusDisplay {
  readonly stopped?: HostInstance | null;
  /** Newest mux first, with the last legacy report at the end. */
  readonly reports: Readonly<
    Record<string, readonly CredentialReport[] | undefined>
  >;
  readonly report: (
    hostId: string,
    state: HostCredentialState,
    userId: string,
    connection: LocalConnection | null,
  ) => void;
  readonly clear: (hostId: string, opening: (() => boolean) | null) => void;
}

export function currentCredentialReport(
  store: HostCredentialStatusDisplay,
  hostId: string | null,
): CredentialReport | undefined {
  if (hostId === null) return undefined;
  return store.reports[hostId]?.find(
    ({ connection }) => connection === null || connection.opening(),
  );
}

/** Last reported status for presentation only; it never authorizes a mint. */
export const useHostCredentialStatusStore = create<HostCredentialStatusDisplay>(
  (set) => ({
    reports: {},
    report: (hostId, state, userId, connection) => {
      if (accountUserId(useAuthStore.getState()) !== userId) return;
      if (connection !== null && !connection.opening()) return;
      set(({ reports }) => {
        const others = (reports[hostId] ?? []).filter(
          (item) => item.connection?.opening !== connection?.opening,
        );
        const next = { state, connection };
        if (connection === null) others.push(next);
        else others.unshift(next);
        return { reports: { ...reports, [hostId]: others } };
      });
    },
    clear: (hostId, opening) =>
      set((current) => {
        const previous = current.reports[hostId];
        if (!previous) return current;
        const remaining =
          opening === null
            ? []
            : previous.filter((item) => item.connection?.opening !== opening);
        if (remaining.length === previous.length) return current;
        const reports = { ...current.reports };
        if (remaining.length === 0) delete reports[hostId];
        else reports[hostId] = remaining;
        return { reports };
      }),
  }),
);

useAuthStore.subscribe((next, previous) => {
  if (accountUserId(next) !== accountUserId(previous))
    useHostCredentialStatusStore.setState({ reports: {}, stopped: null });
});
