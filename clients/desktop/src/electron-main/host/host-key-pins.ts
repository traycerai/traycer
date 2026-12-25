import { app, dialog } from "electron";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { join } from "node:path";
import { z } from "zod";
import { describeLogError, log } from "../app/logger";
import { createJsonFileStore } from "../app/json-file-store";
import {
  installHostKeyPinStore,
  canonicalHostStaticKey,
  heldHostPqKey,
  hostVerificationCode,
  sameHostStaticKey,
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
  pins: z.record(z.string(), z.string()).default({}),
  pqPins: z
    .record(
      z.string(),
      z.object({ publicKey: z.string(), pqPublicKey: z.string() }),
    )
    .nullable()
    .default({})
    .catch(null),
});

type Payload = z.infer<typeof payloadSchema>;

const FALLBACK: Payload = { pins: {}, pqPins: {} };

function parsePayload(value: unknown): Payload {
  return payloadSchema.parse(value);
}

type Review = {
  readonly hostId: string;
  readonly code: string;
  readonly isCurrent: () => boolean;
  readonly readHost: () => Promise<HostListItem | null>;
};

let review: ((request: Review) => Promise<boolean>) | null = null;

export async function verifyDesktopHostKey(request: Review): Promise<boolean> {
  if (review === null || !/^[A-F0-9]{8}(-[A-F0-9]{8}){7}$/.test(request.code))
    return false;
  return review(request);
}

export function installDesktopHostKeyPins(): void {
  const filePath = join(app.getPath("userData"), STORE_FILE_NAME);
  const file = createJsonFileStore<Payload>(filePath, FALLBACK, parsePayload);
  // Memoised on the PROMISE, not on its result: two registry reads can be in
  // flight at once (the renderer's directory poll and main's own jar-stream
  // resolve), and memoising the settled value let both start a load, both see
  // an empty map, and the second's write clobber the first's first-sight pin.
  let pins: Promise<Payload> | null = null;
  const pendingStaticPins = new Map<string, Promise<string>>();
  // A failed strict save may have renamed an approved replacement. Only that
  // exact pair can complete without another confirmation, after directory sync.
  const pendingReplacements = new Map<string, string>();
  let writes: Promise<void> = Promise.resolve();
  let pendingWrites = 0;
  let writeEpoch = 0;
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    pendingWrites += 1;
    writeEpoch += 1;
    const result = writes.then(action);
    writes = result.then(
      () => {
        pendingWrites -= 1;
      },
      () => {
        pendingWrites -= 1;
      },
    );
    return result;
  };
  const loaded = (): Promise<Payload> => {
    pins ??= file
      .load()
      .then((payload) => ({
        pins: { ...payload.pins },
        pqPins: payload.pqPins === null ? null : { ...payload.pqPins },
      }))
      .catch((error: unknown) => {
        pins = null;
        throw error;
      });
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
      const readEpoch = writeEpoch;
      if (pendingWrites > 0) throw new Error("host key persistence pending");
      const current = await file.loadStrict();
      if (pendingWrites > 0 || writeEpoch !== readEpoch)
        throw new Error("host key persistence changed during read");
      if (current.pqPins === null)
        throw new Error("remembered host keys are invalid");
      const entry = current.pqPins[hostId];
      if (
        entry === undefined ||
        !sameHostStaticKey(hostId, entry.publicKey, publicKey)
      )
        return null;
      // Do not wait for an in-flight write on a dial. A transient read
      // failure lets the caller use its offered K and retry the comparison.
      await file.syncPendingStrict();
      const confirmed = await file.loadStrict();
      if (pendingWrites > 0 || writeEpoch !== readEpoch)
        throw new Error("host key persistence changed during read");
      if (confirmed.pqPins === null)
        throw new Error("remembered host keys are invalid");
      const durable = confirmed.pqPins[hostId];
      return durable !== undefined &&
        sameHostStaticKey(hostId, durable.publicKey, publicKey)
        ? durable.pqPublicKey
        : null;
    },
    async readAllPq() {
      const readEpoch = writeEpoch;
      if (pendingWrites > 0) throw new Error("host key persistence pending");
      // As in `readPq`, a renamed file counts once its directory is synced.
      await file.syncPendingStrict();
      const { pqPins } = await file.loadStrict();
      if (pqPins === null) throw new Error("remembered host keys are invalid");
      return {
        isCurrent: () => pendingWrites === 0 && writeEpoch === readEpoch,
        pqKeyFor: (hostId, publicKey) => {
          const entry = pqPins[hostId];
          return entry !== undefined &&
            sameHostStaticKey(hostId, entry.publicKey, publicKey)
            ? entry.pqPublicKey
            : null;
        },
      };
    },
    async pin(hostId, publicKey) {
      const current = await loaded();
      const pending = pendingStaticPins.get(hostId);
      if (pending !== undefined) return pending;
      const write = serialize(async (): Promise<string> => {
        // Do not save a fallback-empty load over an unreadable file. The
        // classical read still has its historical fallback behavior.
        const loadedDisk = await file.loadStrict();
        const disk = {
          pins: { ...loadedDisk.pins },
          pqPins: loadedDisk.pqPins === null ? null : { ...loadedDisk.pqPins },
        };
        const incumbent = disk.pins[hostId];
        if (incumbent !== undefined) {
          // An earlier rename may still owe a directory sync after a failed
          // strict save. Equivalent durable content does not get rewritten.
          await file.syncPendingStrict();
          current.pins[hostId] = incumbent;
          return incumbent;
        }
        if (disk.pqPins === null)
          throw new Error("remembered host keys are invalid");
        delete disk.pqPins[hostId];
        const canonical = canonicalHostStaticKey(publicKey);
        disk.pins[hostId] = canonical;
        await file.saveStrict(disk);
        Object.assign(current.pins, disk.pins);
        current.pqPins = disk.pqPins;
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
        return canonical;
      });
      pendingStaticPins.set(hostId, write);
      try {
        return await write;
      } finally {
        if (pendingStaticPins.get(hostId) === write)
          pendingStaticPins.delete(hostId);
      }
    },
    async pinPq(hostId, publicKey, pqPublicKey) {
      const current = await loaded();
      return serialize(async () => {
        const loadedDisk = await file.loadStrict();
        const disk = {
          pins: { ...loadedDisk.pins },
          pqPins: loadedDisk.pqPins === null ? null : { ...loadedDisk.pqPins },
        };
        const pinnedStatic = disk.pins[hostId];
        if (
          pinnedStatic === undefined ||
          !sameHostStaticKey(hostId, pinnedStatic, publicKey)
        )
          throw new Error("static host key is not pinned");
        if (disk.pqPins === null)
          throw new Error("remembered host keys are invalid");
        const incumbent = disk.pqPins[hostId];
        if (
          incumbent !== undefined &&
          sameHostStaticKey(hostId, incumbent.publicKey, publicKey)
        ) {
          await file.syncPendingStrict();
          return incumbent.pqPublicKey;
        }
        disk.pqPins[hostId] = {
          publicKey: canonicalHostStaticKey(publicKey),
          pqPublicKey,
        };
        await file.saveStrict(disk);
        Object.assign(current.pins, disk.pins);
        current.pqPins = disk.pqPins;
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
        return pqPublicKey;
      });
    },
    describeLocation() {
      return filePath;
    },
  };

  // The renderer cannot select a key to install. Require independent comparison
  // in a native prompt, then re-check both the directory and the incumbent.
  review = async ({ hostId, code, isCurrent, readHost }) => {
    const current = await loaded();
    const incumbent = current.pins[hostId];
    if (typeof incumbent !== "string" || !isCurrent()) return false;
    const matchingHost = async (): Promise<HostListItem | null> => {
      const host = await readHost();
      if (
        !isCurrent() ||
        host === null ||
        host.hostId !== hostId ||
        hostVerificationCode(
          hostId,
          host.publicKey,
          host.pqPublicKey ?? null,
        ) !== code
      )
        return null;
      return host;
    };
    const offered = await matchingHost();
    if (offered === null) return false;
    if (pendingReplacements.has(hostId)) {
      const recovered = await serialize(async () => {
        await file.syncPendingStrict();
        const disk = await file.loadStrict();
        const key = disk.pins[hostId];
        const pq = disk.pqPins?.[hostId];
        if (!isCurrent() || current.pins[hostId] !== incumbent) return false;
        if (
          key === undefined ||
          disk.pqPins === null ||
          (pq !== undefined && pq.publicKey !== key)
        )
          return false;
        const savedCode = hostVerificationCode(
          hostId,
          key,
          pq?.pqPublicKey ?? null,
        );
        // A later first-sight pin can already have published the approved
        // pair in memory. Check the pair before testing for an unchanged key.
        if (savedCode !== pendingReplacements.get(hostId)) {
          if (key !== incumbent) return false;
          pendingReplacements.delete(hostId);
          return null;
        }
        current.pins[hostId] = key;
        current.pqPins = disk.pqPins;
        pendingReplacements.delete(hostId);
        return savedCode === code;
      });
      if (recovered !== null) return recovered;
    }
    if (sameHostStaticKey(hostId, incumbent, offered.publicKey)) return false;
    const answer = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Cancel", "Trust verified key"],
      defaultId: 0,
      cancelId: 0,
      message: "Trust this computer’s new key?",
      detail: `Compare this code with the one shown by traycer host status on the other computer. Only continue if every group matches and you expected the key to change.\n\n${code}`,
    });
    if (answer.response !== 1 || !isCurrent()) return false;
    const host = await matchingHost();
    if (host === null) return false;
    return serialize(async () => {
      const disk = await file.loadStrict();
      const oldPq = disk.pqPins?.[hostId];
      if (
        !isCurrent() ||
        disk.pqPins === null ||
        current.pins[hostId] !== incumbent ||
        disk.pins[hostId] !== incumbent ||
        (oldPq !== undefined &&
          !sameHostStaticKey(hostId, oldPq.publicKey, incumbent)) ||
        (host.pqPublicKey == null &&
          (oldPq !== undefined || heldHostPqKey(hostId, incumbent) !== null))
      )
        return false;
      const publicKey = canonicalHostStaticKey(host.publicKey);
      const next: Payload = {
        pins: { ...disk.pins, [hostId]: publicKey },
        pqPins: {
          ...disk.pqPins,
          ...(host.pqPublicKey == null
            ? {}
            : {
                [hostId]: { publicKey, pqPublicKey: host.pqPublicKey },
              }),
        },
      };
      pendingReplacements.set(hostId, code);
      await file.saveStrict(next);
      pendingReplacements.delete(hostId);
      current.pins[hostId] = publicKey;
      current.pqPins = next.pqPins;
      return true;
    });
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
