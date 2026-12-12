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

vi.hoisted(() => {
  vi.resetModules();
});

const reserveFault = vi.hoisted(() => ({
  reserveRelease: null as ReserveReleaseWitness | null,
  reserveComplete: null as ReserveCompleteWitness | null,
  /** Unlinks of the awaited reserve's lock still to refuse, as Windows can. */
  lockUnlinkRefusals: 0,
  /** Lock those refusals still cover after the reserve witness is cleared. */
  lockUnlinkPath: null as string | null,
  /** Resolved by the refusal that spends the budget, before release returns. */
  lockUnlinkFinished: null as {
    promise: Promise<void>;
    resolve: () => void;
  } | null,
  temporaryLockMetadata: new Map<string, LockMetadata>(),
  lockOwnerMetadata: new Map<string, LockMetadata>(),
  reserveFillGate: null as {
    credentialsPath: string;
    enter: () => void;
    wait: Promise<void>;
  } | null,
}));

export { reserveFault };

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
  reserveFault.reserveFillGate = gate;
  return {
    waitForEntry: () =>
      waitForReserveWitness(
        entered.promise,
        `the credentials reserve fill at ${credentialsPath}`,
      ),
    release: () => release.resolve(),
    hasEntered: () => hasEntered,
    clear: () => {
      if (reserveFault.reserveFillGate === gate)
        reserveFault.reserveFillGate = null;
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
  reserveFault.reserveRelease = registration;
  try {
    const result = await write();
    await waitForReserveWitness(
      released.promise,
      `the credentials reserve to release the lock at ${paths.lockPath}`,
    );
    return result;
  } finally {
    if (reserveFault.reserveRelease === registration)
      reserveFault.reserveRelease = null;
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
  reserveFault.reserveComplete = registration;
  // Later release attempts still name this lock after the reserve wait returns.
  if (reserveFault.lockUnlinkRefusals > 0) {
    reserveFault.lockUnlinkPath = paths.lockPath;
    reserveFault.lockUnlinkFinished = Promise.withResolvers<void>();
  }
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
    if (
      reserveFault.reserveComplete === registration &&
      (reserveFault.lockUnlinkPath !== paths.lockPath ||
        reserveFault.lockUnlinkRefusals === 0)
    )
      reserveFault.reserveComplete = null;
  }
}

/** Resolves when the armed budget's last unlink refusal is delivered. */
export function awaitReserveLockUnlinkRefusal(): Promise<void> {
  const finished = reserveFault.lockUnlinkFinished;
  if (finished === null) {
    return Promise.reject(
      new Error("no reserve lock unlink refusal is in progress"),
    );
  }
  return waitForReserveWitness(
    finished.promise,
    `the credentials reserve lock at ${reserveFault.lockUnlinkPath} to exhaust its refused release`,
  );
}

export function resetReserveLockUnlinkRefusal(): void {
  const path = reserveFault.lockUnlinkPath;
  reserveFault.lockUnlinkRefusals = 0;
  reserveFault.lockUnlinkPath = null;
  const finished = reserveFault.lockUnlinkFinished;
  reserveFault.lockUnlinkFinished = null;
  finished?.resolve();
  if (path !== null && reserveFault.reserveComplete?.lockPath === path)
    reserveFault.reserveComplete = null;
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const handle = await actual.open(...args);
      const reserveGate = reserveFault.reserveFillGate;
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
      return handle;
    },
    link: vi.fn(async (...args: Parameters<typeof actual.link>) => {
      const source = String(args[0]);
      const destination = String(args[1]);
      const temporaryMetadata = reserveFault.temporaryLockMetadata.get(source);
      const existingMetadata = reserveFault.lockOwnerMetadata.get(source);
      await actual.link(...args);
      if (temporaryMetadata !== undefined) {
        reserveFault.lockOwnerMetadata.set(destination, temporaryMetadata);
        reserveFault.temporaryLockMetadata.delete(source);
      } else if (existingMetadata !== undefined) {
        reserveFault.lockOwnerMetadata.set(destination, existingMetadata);
      }
    }),
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      const pathString = String(path);
      const ownerAtUnlink =
        reserveFault.lockOwnerMetadata.get(pathString) ?? null;
      const ownerNonceAtUnlink = ownerAtUnlink?.acquisitionNonce;
      const configuredRelease = reserveFault.reserveRelease;
      const reserveRelease =
        configuredRelease !== null &&
        pathString === configuredRelease.lockPath &&
        ownerAtUnlink?.reason === "credentials-reserve"
          ? configuredRelease
          : null;
      const configuredComplete = reserveFault.reserveComplete;
      const reserveComplete =
        configuredComplete !== null &&
        pathString === configuredComplete.lockPath
          ? configuredComplete
          : null;
      const refusalArmed =
        reserveFault.lockUnlinkRefusals > 0 &&
        reserveFault.lockUnlinkPath !== null &&
        pathString === reserveFault.lockUnlinkPath;
      try {
        if (refusalArmed) {
          reserveFault.lockUnlinkRefusals -= 1;
          if (reserveFault.lockUnlinkRefusals === 0) {
            if (reserveFault.reserveComplete?.lockPath === pathString)
              reserveFault.reserveComplete = null;
            reserveFault.lockUnlinkFinished?.resolve();
          }
          throw Object.assign(new Error("lock unlink refused"), {
            code: "EPERM",
          });
        }
        await actual.unlink(path);
        if (
          ownerNonceAtUnlink !== undefined &&
          reserveFault.lockOwnerMetadata.get(pathString)?.acquisitionNonce ===
            ownerNonceAtUnlink
        )
          reserveFault.lockOwnerMetadata.delete(pathString);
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
      if (typeof args[1] !== "string") return;
      try {
        const lock = JSON.parse(args[1]) as {
          reason?: unknown;
          acquisitionNonce?: unknown;
        };
        if (
          typeof lock.reason === "string" &&
          typeof lock.acquisitionNonce === "string"
        )
          reserveFault.temporaryLockMetadata.set(filePath, {
            reason: lock.reason,
            acquisitionNonce: lock.acquisitionNonce,
          });
      } catch {
        // Only parse lock metadata from temporary files when it is valid JSON.
      }
    }),
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args);
      const filePath = String(args[0]);
      reserveFault.temporaryLockMetadata.delete(filePath);
    }),
  };
});
