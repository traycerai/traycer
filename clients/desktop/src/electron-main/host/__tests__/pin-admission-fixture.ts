import { vi } from "vitest";
import { installHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";

export function holdStaticPinRead(
  heldHostId: string,
  seed: Readonly<Record<string, string>>,
) {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const pins = new Map(Object.entries(seed));
  const pqPins = new Map<string, string>();
  const mismatch = vi.fn();
  let held = false;
  installHostKeyPinStore({
    store: {
      read: async (hostId) => {
        if (hostId === heldHostId && !held) {
          held = true;
          started.resolve();
          await gate.promise;
        }
        return pins.get(hostId) ?? null;
      },
      pin: async (hostId, publicKey, isCurrent) => {
        if (!isCurrent()) return null;
        if (!pins.has(hostId)) pins.set(hostId, publicKey);
        return pins.get(hostId) ?? null;
      },
      readPq: async (hostId, _publicKey) => pqPins.get(hostId) ?? null,
      pinPq: async (hostId, _publicKey, key, isCurrent, claim, committed) => {
        if (!isCurrent()) return null;
        const incumbent = pqPins.get(hostId);
        if (incumbent !== undefined) return incumbent;
        if (!claim()) return null;
        pqPins.set(hostId, key);
        committed();
        return key;
      },
      describeLocation: () => "/tmp/test-host-key-pins.json",
    },
    onMismatch: mismatch,
    onPinWriteFailed: () => undefined,
  });
  return {
    started: started.promise,
    release: gate.resolve,
    pins,
    pqPins,
    mismatch,
  };
}
