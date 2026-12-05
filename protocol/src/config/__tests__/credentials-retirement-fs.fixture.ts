import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { vi } from "vitest";
import { isCredentialsReserveComplete } from "../credentials-reserve";

vi.hoisted(() => {
  vi.resetModules();
});

const retirementFault = vi.hoisted(() => ({
  phase: "" as
    | ""
    | "journal"
    | "prepare"
    | "prepare-io"
    | "unlink"
    | "finalize"
    | "promotion",
  credentialsPath: "",
  metaPath: "",
  journalPath: "",
  journalRenames: 0,
  failPromotionSync: false,
  failAbandonedStageSync: false,
  abandonedStage: false,
  beforeStageOpen: null as ((path: string) => void) | null,
  journalReadFails: false,
  uncodedFailure: null as "scan" | "stage" | null,
  reserveRelease: null as {
    lockPath: string;
    complete: () => Promise<void>;
  } | null,
  reportMalformedAfterUnlink: false,
  rejectStageUntilReserveReleased: false,
  stageSpaceFailures: 0,
}));

export { retirementFault };

export async function awaitCredentialReserve(
  paths: { readonly credentialsPath: string; readonly lockPath: string },
  write: () => Promise<void>,
): Promise<void> {
  const ready = Promise.withResolvers<void>();
  retirementFault.reserveRelease = {
    lockPath: paths.lockPath,
    complete: async () => {
      if (await isCredentialsReserveComplete(paths.credentialsPath))
        ready.resolve();
    },
  };
  try {
    await write();
    await ready.promise;
  } finally {
    retirementFault.reserveRelease = null;
  }
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn((...args: Parameters<typeof actual.readdir>) =>
      retirementFault.uncodedFailure === "scan" &&
      String(args[0]) === dirname(retirementFault.metaPath)
        ? Promise.reject(new Error("internal scan failure"))
        : actual.readdir(...args),
    ),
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
      if (path.startsWith(retirementFault.metaPath + ".retirement-"))
        retirementFault.beforeStageOpen?.(path);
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
      if (
        retirementFault.failAbandonedStageSync &&
        retirementFault.abandonedStage &&
        path === dirname(retirementFault.metaPath)
      ) {
        retirementFault.failAbandonedStageSync = false;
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
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      if (
        retirementFault.phase === "unlink" &&
        String(path) === retirementFault.credentialsPath
      )
        throw Object.assign(new Error("test unlink fault"), { code: "EACCES" });
      await actual.unlink(path);
      if (String(path).startsWith(retirementFault.metaPath + ".retirement-"))
        retirementFault.abandonedStage = true;
      const release = retirementFault.reserveRelease;
      if (release !== null && String(path) === release.lockPath)
        await release.complete();
    }),
    rename: vi.fn((...args: Parameters<typeof actual.rename>) => {
      const [src, dst] = args.map(String);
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
        retirementFault.phase === "journal" &&
        dst === retirementFault.journalPath
      )
        return Promise.reject(
          Object.assign(new Error("test journal write fault"), { code: "EIO" }),
        );
      if (
        (retirementFault.phase === "prepare" &&
          dst === retirementFault.metaPath) ||
        (retirementFault.phase === "prepare-io" &&
          dst === retirementFault.metaPath &&
          src.includes(".retirement-")) ||
        (retirementFault.phase === "finalize" &&
          dst === retirementFault.metaPath &&
          !src.includes(".retirement-")) ||
        (retirementFault.phase === "promotion" &&
          dst === retirementFault.journalPath &&
          retirementFault.journalRenames > 1)
      )
        return Promise.reject(
          Object.assign(new Error("test retirement write fault"), {
            code: "ENOSPC",
          }),
        );
      return actual.rename(...args);
    }),
  };
});
