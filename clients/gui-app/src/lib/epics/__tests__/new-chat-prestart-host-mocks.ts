import { vi } from "vitest";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import {
  prestartBinding,
  type FakePrestartClient,
} from "./new-chat-prestart-fixtures";

/**
 * The stream transport an early agent's connection reads for each host,
 * answered from `prestartHosts`. Import this before the code under test.
 */
const hosts = vi.hoisted(
  (): { bindings: Map<string, StreamRuntimeBinding> } => ({
    bindings: new Map(),
  }),
);

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) =>
    hostId === null ? null : (hosts.bindings.get(hostId) ?? null),
}));

export const prestartHosts = hosts;

/** Gives `hostId` `client` as its stream transport. */
export function installPrestartHost(
  hostId: string,
  client: FakePrestartClient,
  pins: { held: number },
): StreamRuntimeBinding {
  const binding = prestartBinding(hostId, client, pins);
  hosts.bindings.set(hostId, binding);
  return binding;
}

export function clearPrestartHosts(): void {
  hosts.bindings.clear();
}
