import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { onTestFailed, vi } from "vitest";
import { isCredentialsReserveComplete } from "../credentials-reserve";
type LockMetadata = {
  readonly reason: string;
  readonly acquisitionNonce: string;
};

type ReserveReleaseWitness = {
  lockPath: string;
  released: () => void;
};

type ReserveCompleteWitness = {
  lockPath: string;
  recheck: () => Promise<void>;
};

type RetirementIoStep =
  | "orphan scan"
  | "stage create"
  | "stage close"
  | "stage write"
  | "stage directory sync"
  | "intent replace"
  | "intent directory sync"
  | "stage rename"
  | "stage stat"
  | "stage unlink"
  | "core directory sync"
  | "core file sync"
  | "receipt replace"
  | "receipt directory sync";

vi.hoisted(() => {
  vi.resetModules();
});

const retirementFault = vi.hoisted(() => ({
  phase: "" as
    | ""
    | "journal"
    | "prepare"
    | "prepare-blocked"
    | "prepare-io"
    | "unlink"
    | "finalize"
    | "promotion"
    | "after-unlink"
    | "finalize-once"
    | "finalize-eio"
    | "quarantine",
  credentialsPath: "",
  metaPath: "",
  journalPath: "",
  journalRenames: 0,
  failPromotionSync: false,
  failAbandonedStageSync: false,
  abandonedStageSyncFailures: 0,
  abandonedStage: false,
  beforeStageOpen: null as ((path: string) => void) | null,
  journalReadFails: false,
  uncodedFailure: null as "scan" | "stage" | null,
  reserveRelease: null as ReserveReleaseWitness | null,
  reserveComplete: null as ReserveCompleteWitness | null,
  /** Unlinks of the awaited reserve's lock still to refuse, as Windows can. */
  lockUnlinkRefusals: 0,
  temporaryLockMetadata: new Map<string, LockMetadata>(),
  lockOwnerMetadata: new Map<string, LockMetadata>(),
  reserveFillGate: null as {
    credentialsPath: string;
    enter: () => void;
    wait: Promise<void>;
  } | null,
  reportMalformedAfterUnlink: false,
  onQuarantineUnlinked: null as (() => void) | null,
  rejectStageUntilReserveReleased: false,
  stageSpaceFailures: 0,
  transientWrite: null as {
    step: RetirementIoStep;
    hit: boolean;
    scans: number;
    intentWritten: boolean;
    preparePublished: boolean;
    receiptWritten: boolean;
  } | null,
}));

export { retirementFault };
export type { RetirementIoStep };

export function startRetirementFault(step: RetirementIoStep) {
  const fault = {
    step,
    hit: false,
    scans: 0,
    intentWritten: false,
    preparePublished: false,
    receiptWritten: false,
  };
  retirementFault.transientWrite = fault;
  return fault;
}

function faultRetirementWrite(step: RetirementIoStep): void {
  const write = retirementFault.transientWrite;
  if (write?.step !== step || write.hit) return;
  write.hit = true;
  throw Object.assign(new Error(`transient ${step} failure`), {
    code: "EBUSY",
  });
}

export function gateCredentialsReserveFill(credentialsPath: string): {
  readonly waitForEntry: () => Promise<void>;
  readonly release: () => void;
  readonly hasEntered: () => boolean;
  readonly clear: () => void;
} {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let hasEntered = false;
  const gate = {
    credentialsPath,
    enter: () => {
      hasEntered = true;
      entered.resolve();
    },
    wait: release.promise,
  };
  retirementFault.reserveFillGate = gate;
  return {
    waitForEntry: () =>
      waitForReserveWitness(
        entered.promise,
        `the credentials reserve fill at ${credentialsPath}`,
      ),
    release: () => release.resolve(),
    hasEntered: () => hasEntered,
    clear: () => {
      if (retirementFault.reserveFillGate === gate)
        retirementFault.reserveFillGate = null;
    },
  };
}

// Bounded by the test's own timeout alone: a fill that is only slow is waited
// for, and one that never arrives fails its test with the wait named.
async function waitForReserveWitness(
  witness: Promise<void>,
  description: string,
): Promise<void> {
  let waiting = true;
  onTestFailed(({ task }) => {
    if (!waiting) return;
    for (const error of task.result?.errors ?? [])
      error.message = `${error.message}\nStill waiting for ${description}.`;
  });
  try {
    await witness;
  } finally {
    waiting = false;
  }
}

export async function awaitCredentialsLockRelease<T>(
  paths: { readonly lockPath: string },
  write: () => Promise<T>,
): Promise<T> {
  const released = Promise.withResolvers<void>();
  const registration = {
    lockPath: paths.lockPath,
    released: () => released.resolve(),
  };
  retirementFault.reserveRelease = registration;
  try {
    const result = await write();
    await waitForReserveWitness(
      released.promise,
      `the credentials reserve to release the lock at ${paths.lockPath}`,
    );
    return result;
  } finally {
    if (retirementFault.reserveRelease === registration)
      retirementFault.reserveRelease = null;
  }
}

export async function awaitCredentialReserve<T>(
  paths: { readonly credentialsPath: string; readonly lockPath: string },
  write: () => Promise<T>,
): Promise<T> {
  const ready = Promise.withResolvers<void>();
  const registration: ReserveCompleteWitness = {
    lockPath: paths.lockPath,
    recheck: async () => {
      if (await isCredentialsReserveComplete(paths.credentialsPath))
        ready.resolve();
    },
  };
  retirementFault.reserveComplete = registration;
  try {
    const result = await write();
    // A reserve left whole takes no lock again, so no later release would look.
    await registration.recheck();
    await waitForReserveWitness(
      ready.promise,
      `the complete credentials reserve at ${paths.credentialsPath}`,
    );
    return result;
  } finally {
    if (retirementFault.reserveComplete === registration)
      retirementFault.reserveComplete = null;
  }
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      if (String(args[0]) === dirname(retirementFault.metaPath)) {
        if (retirementFault.uncodedFailure === "scan")
          throw new Error("internal scan failure");
        const write = retirementFault.transientWrite;
        if (write !== null && ++write.scans === 2)
          faultRetirementWrite("orphan scan");
      }
      return actual.readdir(...args);
    }),
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      if (String(args[0]).startsWith(retirementFault.metaPath + ".retirement-"))
        faultRetirementWrite("stage stat");
      return actual.lstat(...args);
    }),
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (
        retirementFault.journalReadFails &&
        path === retirementFault.journalPath
      )
        return Promise.reject(
          Object.assign(new Error("journal read denied"), { code: "EACCES" }),
        );
      return retirementFault.reportMalformedAfterUnlink &&
        path === retirementFault.credentialsPath &&
        !existsSync(path)
        ? Promise.resolve("{")
        : actual.readFile(...args);
    }),
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const isStage = path.startsWith(
        retirementFault.metaPath + ".retirement-",
      );
      if (isStage) {
        faultRetirementWrite("stage create");
        retirementFault.beforeStageOpen?.(path);
      }
      if (
        retirementFault.rejectStageUntilReserveReleased &&
        path.startsWith(retirementFault.metaPath + ".retirement-") &&
        existsSync(retirementFault.credentialsPath + ".reserve.0")
      ) {
        retirementFault.stageSpaceFailures += 1;
        throw Object.assign(new Error("staging disk is full"), {
          code: "ENOSPC",
        });
      }
      const handle = await actual.open(...args);
      const reserveGate = retirementFault.reserveFillGate;
      if (
        reserveGate !== null &&
        path === `${reserveGate.credentialsPath}.reserve.0` &&
        args[1] === "wx"
      ) {
        const sync = handle.sync.bind(handle);
        vi.spyOn(handle, "sync").mockImplementation(async () => {
          reserveGate.enter();
          await reserveGate.wait;
          await sync();
        });
      }
      const write = retirementFault.transientWrite;
      if (write !== null) {
        if (isStage) {
          const close = handle.close.bind(handle);
          vi.spyOn(handle, "close").mockImplementation(async () => {
            faultRetirementWrite("stage close");
            await close();
          });
        } else if (
          path === dirname(retirementFault.metaPath) ||
          path === retirementFault.metaPath
        ) {
          const sync = handle.sync.bind(handle);
          vi.spyOn(handle, "sync").mockImplementation(async () => {
            if (path === retirementFault.metaPath)
              faultRetirementWrite("core file sync");
            else if (write.receiptWritten)
              faultRetirementWrite("receipt directory sync");
            else if (write.preparePublished)
              faultRetirementWrite("core directory sync");
            else if (write.intentWritten)
              faultRetirementWrite("intent directory sync");
            else faultRetirementWrite("stage directory sync");
            await sync();
          });
        }
      }
      if (
        retirementFault.failAbandonedStageSync &&
        retirementFault.abandonedStage &&
        path === dirname(retirementFault.metaPath)
      ) {
        retirementFault.abandonedStageSyncFailures += 1;
        vi.spyOn(handle, "sync").mockRejectedValue(
          Object.assign(new Error("stage cleanup sync failed"), {
            code: "EIO",
          }),
        );
      }
      if (
        retirementFault.failPromotionSync &&
        retirementFault.journalRenames >= 2 &&
        path === dirname(retirementFault.metaPath)
      ) {
        vi.spyOn(handle, "sync").mockRejectedValue(
          Object.assign(new Error("directory sync failed"), { code: "EIO" }),
        );
      }
      return handle;
    },
    link: vi.fn(async (...args: Parameters<typeof actual.link>) => {
      const source = String(args[0]);
      const destination = String(args[1]);
      const temporaryMetadata =
        retirementFault.temporaryLockMetadata.get(source);
      const existingMetadata = retirementFault.lockOwnerMetadata.get(source);
      await actual.link(...args);
      if (temporaryMetadata !== undefined) {
        retirementFault.lockOwnerMetadata.set(destination, temporaryMetadata);
        retirementFault.temporaryLockMetadata.delete(source);
      } else if (existingMetadata !== undefined) {
        retirementFault.lockOwnerMetadata.set(destination, existingMetadata);
      }
    }),
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      if (String(path).startsWith(retirementFault.metaPath + ".retirement-"))
        faultRetirementWrite("stage unlink");
      if (
        retirementFault.phase === "unlink" &&
        String(path) === retirementFault.credentialsPath
      )
        throw Object.assign(new Error("test unlink fault"), { code: "EACCES" });
      const pathString = String(path);
      const ownerAtUnlink =
        retirementFault.lockOwnerMetadata.get(pathString) ?? null;
      const ownerNonceAtUnlink = ownerAtUnlink?.acquisitionNonce;
      const configuredRelease = retirementFault.reserveRelease;
      const reserveRelease =
        configuredRelease !== null &&
        pathString === configuredRelease.lockPath &&
        ownerAtUnlink?.reason === "credentials-reserve"
          ? configuredRelease
          : null;
      const configuredComplete = retirementFault.reserveComplete;
      const reserveComplete =
        configuredComplete !== null &&
        pathString === configuredComplete.lockPath
          ? configuredComplete
          : null;
      try {
        if (
          reserveComplete !== null &&
          retirementFault.lockUnlinkRefusals > 0
        ) {
          retirementFault.lockUnlinkRefusals -= 1;
          throw Object.assign(new Error("lock unlink refused"), {
            code: "EPERM",
          });
        }
        await actual.unlink(path);
        if (
          ownerNonceAtUnlink !== undefined &&
          retirementFault.lockOwnerMetadata.get(pathString)
            ?.acquisitionNonce === ownerNonceAtUnlink
        )
          retirementFault.lockOwnerMetadata.delete(pathString);
        if (
          String(path) === `${retirementFault.credentialsPath}.quarantine.json`
        )
          retirementFault.onQuarantineUnlinked?.();
        if (String(path).startsWith(retirementFault.metaPath + ".retirement-"))
          retirementFault.abandonedStage = true;
        reserveRelease?.released();
      } finally {
        // A refused unlink ends a fill as surely as one that lands, and its
        // holder may never unlink again.
        if (reserveComplete !== null) await reserveComplete.recheck();
      }
    }),
    writeFile: vi.fn(async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args);
      const filePath = String(args[0]);
      if (typeof args[1] === "string") {
        try {
          const lock = JSON.parse(args[1]) as {
            reason?: unknown;
            acquisitionNonce?: unknown;
          };
          if (
            typeof lock.reason === "string" &&
            typeof lock.acquisitionNonce === "string"
          )
            retirementFault.temporaryLockMetadata.set(filePath, {
              reason: lock.reason,
              acquisitionNonce: lock.acquisitionNonce,
            });
        } catch {
          // Only parse lock metadata from temporary files when it is valid JSON.
        }
      }
      if (filePath.startsWith(retirementFault.metaPath + ".retirement-"))
        faultRetirementWrite("stage write");
    }),
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args);
      const filePath = String(args[0]);
      // Lock acquisition removes EEXIST temp files with rm in its finally block.
      retirementFault.temporaryLockMetadata.delete(filePath);
    }),
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      const [src, dst] = args.map(String);
      const write = retirementFault.transientWrite;
      const publishStage =
        dst === retirementFault.metaPath && src.includes(".retirement-");
      if (write !== null) {
        if (publishStage) faultRetirementWrite("stage rename");
        if (dst === retirementFault.journalPath)
          faultRetirementWrite(
            write.preparePublished ? "receipt replace" : "intent replace",
          );
      }
      if (
        retirementFault.uncodedFailure === "stage" &&
        dst === retirementFault.metaPath &&
        src.includes(".retirement-")
      )
        throw new Error("internal stage publication failure");
      if (
        (retirementFault.phase !== "" || retirementFault.failPromotionSync) &&
        dst === retirementFault.journalPath
      )
        retirementFault.journalRenames += 1;
      if (
        (retirementFault.phase === "journal" &&
          dst === retirementFault.journalPath) ||
        (retirementFault.phase === "prepare-blocked" &&
          dst === retirementFault.metaPath)
      )
        return Promise.reject(
          Object.assign(new Error("test retirement write fault"), {
            code: "EIO",
          }),
        );
      const coreFinalize =
        dst === retirementFault.metaPath && !src.includes(".retirement-");
      if (retirementFault.phase === "finalize-eio" && coreFinalize)
        return Promise.reject(
          Object.assign(new Error("test core finalize fault"), {
            code: "EIO",
          }),
        );
      if (
        (retirementFault.phase === "finalize-once" && coreFinalize) ||
        (retirementFault.phase === "quarantine" &&
          dst === `${retirementFault.credentialsPath}.quarantine.json`)
      ) {
        if (retirementFault.phase === "finalize-once")
          retirementFault.phase = "";
        return Promise.reject(
          Object.assign(new Error("test retirement write fault"), {
            code: "ENOSPC",
          }),
        );
      }
      if (
        (retirementFault.phase === "prepare" &&
          dst === retirementFault.metaPath) ||
        (retirementFault.phase === "prepare-io" &&
          dst === retirementFault.metaPath &&
          src.includes(".retirement-")) ||
        ((retirementFault.phase === "finalize" ||
          retirementFault.phase === "after-unlink") &&
          dst === retirementFault.metaPath &&
          !src.includes(".retirement-")) ||
        ((retirementFault.phase === "promotion" ||
          retirementFault.phase === "after-unlink") &&
          dst === retirementFault.journalPath &&
          retirementFault.journalRenames > 1)
      )
        return Promise.reject(
          Object.assign(new Error("test retirement write fault"), {
            code: "ENOSPC",
          }),
        );
      await actual.rename(...args);
      if (write !== null) {
        if (publishStage) write.preparePublished = true;
        if (dst === retirementFault.journalPath) {
          if (write.preparePublished) write.receiptWritten = true;
          else write.intentWritten = true;
        }
      }
    }),
  };
});
