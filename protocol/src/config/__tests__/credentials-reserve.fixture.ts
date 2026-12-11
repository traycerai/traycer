import { vi } from "vitest";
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
  credentialsPath: string;
  complete: () => Promise<void>;
};

vi.hoisted(() => {
  vi.resetModules();
});

const reserveFault = vi.hoisted(() => ({
  reserveRelease: null as ReserveReleaseWitness | null,
  reserveComplete: null as ReserveCompleteWitness | null,
  temporaryLockMetadata: new Map<string, LockMetadata>(),
  lockOwnerMetadata: new Map<string, LockMetadata>(),
  reserveFillGate: null as {
    credentialsPath: string;
    enter: () => void;
    wait: Promise<void>;
  } | null,
}));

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
      waitForReserveWitness(entered.promise, "credentials reserve fill"),
    release: () => release.resolve(),
    hasEntered: () => hasEntered,
    clear: () => {
      if (reserveFault.reserveFillGate === gate)
        reserveFault.reserveFillGate = null;
    },
  };
}

const RESERVE_WITNESS_TIMEOUT_MS = 3_000;

async function waitForReserveWitness(
  witness: Promise<void>,
  description: string,
): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      witness,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${description}`)),
          RESERVE_WITNESS_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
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
      "credentials reserve lock release",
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
    credentialsPath: paths.credentialsPath,
    complete: async () => {
      if (await isCredentialsReserveComplete(paths.credentialsPath))
        ready.resolve();
    },
  };
  reserveFault.reserveComplete = registration;
  try {
    const result = await write();
    await waitForReserveWitness(ready.promise, "complete credentials reserve");
    return result;
  } finally {
    if (reserveFault.reserveComplete === registration)
      reserveFault.reserveComplete = null;
  }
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
      await actual.unlink(path);
      if (
        ownerNonceAtUnlink !== undefined &&
        reserveFault.lockOwnerMetadata.get(pathString)?.acquisitionNonce ===
          ownerNonceAtUnlink
      )
        reserveFault.lockOwnerMetadata.delete(pathString);
      reserveRelease?.released();
      if (reserveComplete !== null) await reserveComplete.complete();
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
