import { vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import {
  prestartBinding,
  prestartHostEntry,
  type FakePrestartClient,
} from "./new-chat-prestart-fixtures";

/**
 * The host directory row and stream client an early agent's connection reads,
 * answered from `prestartHosts`. Import this before the code under test.
 */
const hosts = vi.hoisted(
  (): {
    rows: Map<string, HostDirectoryEntry>;
    bindings: Map<string, HostStreamClientBinding>;
  } => ({ rows: new Map(), bindings: new Map() }),
);

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (hosts.rows.get(hostId) ?? null),
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientBindingFor: (host: HostDirectoryEntry) =>
    hosts.bindings.get(host.hostId) ?? null,
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

export const prestartHosts = hosts;

/** Gives `hostId` a directory row and `client` as its stream client. */
export function installPrestartHost(
  hostId: string,
  client: FakePrestartClient,
  pins: { held: number },
): HostStreamClientBinding {
  const binding = prestartBinding(client, pins);
  hosts.rows.set(hostId, prestartHostEntry(hostId));
  hosts.bindings.set(hostId, binding);
  return binding;
}

export function clearPrestartHosts(): void {
  hosts.rows.clear();
  hosts.bindings.clear();
}
