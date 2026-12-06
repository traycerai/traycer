import { app } from "electron";
import { join } from "node:path";
import { z } from "zod";
import { describeLogError, log } from "../app/logger";
import { createJsonFileStore } from "../app/json-file-store";
import {
  installHostKeyPinStore,
  type HostKeyPinMismatchError,
  type HostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostKeyPinMismatch } from "../../ipc-contracts/platform-types";

/**
 * The durable half of the host Noise-static-key TOFU pin
 * (browser-security-hardening H11); the rule itself lives in
 * `@traycer-clients/shared/host-client/host-key-pin`.
 *
 * The file stores the static pin and, when known, the post-quantum pin beside
 * the other desktop stores. These public keys are integrity-relevant rather
 * than secret. Main admits its registry rows before relaying them over IPC;
 * renderers also hold admitted keys in their own process memory.
 */

const STORE_FILE_NAME = "host-key-pins.json";

/**
 * Where a refusal goes so a surface can say it happened, exactly as
 * `setPendingCertificateEmitter` carries the app shell's certificate
 * refusals: this store is installed in the on-ready phase, before the runner
 * host bridge exists, so startup hands the fan-out down afterwards. A refusal
 * before that (or in a shell with no bridge) is logged and nothing more -
 * the host is refused either way, which is the part that must not depend on
 * anyone listening.
 */
let mismatchEmitter: ((entry: HostKeyPinMismatch) => void) | null = null;

export function setHostKeyPinMismatchEmitter(
  emitter: (entry: HostKeyPinMismatch) => void,
): void {
  mismatchEmitter = emitter;
}

const payloadSchema = z.object({
  pins: z.record(z.string(), z.string()).catch({}),
  pqPins: z
    .record(
      z.string(),
      z.object({ publicKey: z.string(), pqPublicKey: z.string() }),
    )
    .catch({}),
});

type Payload = z.infer<typeof payloadSchema>;

const FALLBACK: Payload = { pins: {}, pqPins: {} };

function parsePayload(value: unknown): Payload {
  const parsed = payloadSchema.safeParse(value);
  return parsed.success ? parsed.data : FALLBACK;
}

export function installDesktopHostKeyPins(): void {
  const filePath = join(app.getPath("userData"), STORE_FILE_NAME);
  const file = createJsonFileStore<Payload>(filePath, FALLBACK, parsePayload);
  // Memoised on the PROMISE, not on its result: two registry reads can be in
  // flight at once (the renderer's directory poll and main's own jar-stream
  // resolve), and memoising the settled value let both start a load, both see
  // an empty map, and the second's write clobber the first's first-sight pin.
  let pins: Promise<Payload> | null = null;
  const pendingStaticPins = new Map<string, Promise<string | null>>();
  let writes: Promise<void> = Promise.resolve();
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const result = writes.then(action);
    writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const loaded = (): Promise<Payload> => {
    pins ??= file.load().then((payload) => ({
      pins: { ...payload.pins },
      pqPins: { ...payload.pqPins },
    }));
    return pins;
  };

  const store: HostKeyPinStore = {
    async read(hostId) {
      const current = await loaded();
      const pending = pendingStaticPins.get(hostId);
      if (pending !== undefined) await pending.catch(() => undefined);
      return current.pins[hostId] ?? null;
    },
    async readPq(hostId, publicKey) {
      const current = await loaded();
      await writes;
      const entry = current.pqPins[hostId];
      return entry?.publicKey === publicKey ? entry.pqPublicKey : null;
    },
    async pin(hostId, publicKey, isCurrent) {
      const current = await loaded();
      while (true) {
        if (!isCurrent()) return null;
        const pending = pendingStaticPins.get(hostId);
        if (pending === undefined) break;
        const claimed = await pending.catch(() => null);
        if (!isCurrent()) return null;
        if (claimed !== null) return claimed;
        if (pendingStaticPins.get(hostId) === pending)
          pendingStaticPins.delete(hostId);
      }
      const write = serialize(async (): Promise<string | null> => {
        if (!isCurrent()) return null;
        const incumbent = current.pins[hostId];
        if (incumbent !== undefined) return incumbent;
        const previousPq = current.pqPins[hostId];
        delete current.pqPins[hostId];
        current.pins[hostId] = publicKey;
        try {
          await file.saveStrict(current);
        } catch (cause) {
          delete current.pins[hostId];
          if (
            previousPq !== undefined &&
            current.pqPins[hostId] === undefined
          ) {
            current.pqPins[hostId] = previousPq;
          }
          throw cause;
        }
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
        return publicKey;
      });
      pendingStaticPins.set(hostId, write);
      try {
        return await write;
      } finally {
        if (pendingStaticPins.get(hostId) === write)
          pendingStaticPins.delete(hostId);
      }
    },
    async pinPq(hostId, publicKey, pqPublicKey, isCurrent, claim, committed) {
      const current = await loaded();
      return serialize(async () => {
        if (!isCurrent()) return null;
        if (current.pins[hostId] !== publicKey)
          throw new Error("static host key is not pinned");
        const incumbent = current.pqPins[hostId];
        if (incumbent?.publicKey === publicKey) return incumbent.pqPublicKey;
        if (!claim()) return null;
        current.pqPins[hostId] = { publicKey, pqPublicKey };
        try {
          let saving: Promise<void>;
          try {
            saving = file.saveStrict(current);
          } catch (cause) {
            committed();
            throw cause;
          }
          committed();
          await saving;
        } catch (cause) {
          if (incumbent === undefined) delete current.pqPins[hostId];
          else current.pqPins[hostId] = incumbent;
          throw cause;
        }
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
        return pqPublicKey;
      });
    },
    describeLocation() {
      return filePath;
    },
  };

  installHostKeyPinStore({
    store,
    onPinWriteFailed: (hostId: string, cause: unknown) => {
      log.warn("[host-key-pin] could not access remembered keys", {
        hostId,
        error: describeLogError(cause),
      });
    },
    onMismatch: (error: HostKeyPinMismatchError) => {
      // The log is the record; the fan-out is the surfacing. There is no
      // un-pin affordance to point at, so both carry the file path and the two
      // keys - see `HostKeyPinMismatchError`.
      log.error("[host-key-pin] refusing a host whose key changed", {
        hostId: error.hostId,
        pinnedKey: error.pinnedKey,
        offeredKey: error.offeredKey,
        message: error.message,
      });
      mismatchEmitter?.({
        hostId: error.hostId,
        pinnedKey: error.pinnedKey,
        offeredKey: error.offeredKey,
        pinLocation: filePath,
        remedy: error.message,
        observedAt: Date.now(),
      });
    },
  });
}
