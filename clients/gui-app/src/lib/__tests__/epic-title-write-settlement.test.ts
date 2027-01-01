import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommandRecord,
  CommandResolution,
  CommandState,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { openLoadedEpicSession } from "@/lib/registries/test-support/epic-session-swap-test-support";
import { EpicSessionEndedError } from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { PoolReplacementAbandonedWriteError } from "@/lib/local-epic-write-outcome";
import {
  settleDetachedEpicTitleCommit,
  settleEpicTitleWrite,
} from "@/lib/epic-title-write-settlement";

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: vi.fn(),
}));
const { reportableErrorToast } = await import("@/lib/reportable-error-toast");

/**
 * Vitest ignores unhandled errors here and setup logs process rejections.
 * Listen on Node's process because the DOM can stay silent on rejection.
 */
function captureUnhandledRejections(): {
  readonly seen: unknown[];
  readonly stop: () => void;
} {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  return {
    seen,
    stop: () => {
      process.off("unhandledRejection", onUnhandled);
    },
  };
}

/** Two macrotasks: one for the `.then` to run, one for Node to judge it. */
async function drainRejections(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Build a full CommandRecord. A cast could hide missing required fields. */
function record(
  state: CommandState,
  resolution: CommandResolution | null,
): CommandRecord<EpicWriteCommandIntent> {
  return {
    commandId: "cmd-1",
    intent: { kind: "update-epic-title", title: "next", updatedAt: 1 },
    state,
    delivery: "settled",
    issuedAtMs: 0,
    attempts: 1,
    expectedEntityVersion: null,
    resolution,
  };
}

describe("settleEpicTitleWrite", () => {
  // Never mounted, so no session replaced it and no notice is owed.
  let handle: OpenedStoreForTest;

  beforeEach(() => {
    handle = openLoadedEpicSession("epic-title-write-settlement");
  });

  afterEach(() => {
    vi.mocked(reportableErrorToast).mockClear();
  });

  it("treats the session ending as cancellation: no unhandled rejection, no toast", async () => {
    const capture = captureUnhandledRejections();
    try {
      settleEpicTitleWrite(
        Promise.reject(new EpicSessionEndedError("disposed")),
        { onCommitted: () => {}, source: "test", handle },
      );
      await drainRejections();
      // A fulfillment-only handler leaks the teardown rejection.
      expect(capture.seen).toEqual([]);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    } finally {
      capture.stop();
    }
  });

  it("still runs the caller's committed work", async () => {
    const onCommitted = vi.fn();
    settleEpicTitleWrite(
      Promise.resolve(
        record("committed", {
          kind: "committed",
          hostId: "host-1",
          entityVersion: null,
        }),
      ),
      {
        onCommitted,
        source: "test",
        handle,
      },
    );
    await drainRejections();
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });

  it("still toasts a rejected answer with the authority's reason", async () => {
    const rejected = record("rejected", {
      kind: "rejected",
      code: "E_TITLE_TAKEN",
      reason: "title taken",
      retryable: false,
    });
    settleEpicTitleWrite(Promise.resolve(rejected), {
      onCommitted: () => {
        throw new Error("committed work must not run for a rejected answer");
      },
      source: "Task tabs",
      handle,
    });
    await drainRejections();
    expect(reportableErrorToast).toHaveBeenCalledWith(
      "Couldn't rename task.",
      undefined,
      expect.objectContaining({ message: "title taken", source: "Task tabs" }),
    );
  });

  it("reports a local pool-replacement abandonment once and skips committed effects", async () => {
    const onCommitted = vi.fn();
    settleEpicTitleWrite(
      Promise.reject(new PoolReplacementAbandonedWriteError()),
      { onCommitted, source: "Task tabs", handle },
    );
    await drainRejections();

    expect(onCommitted).not.toHaveBeenCalled();
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).toHaveBeenCalledWith(
      "Couldn't rename task.",
      undefined,
      expect.objectContaining({
        title: "Could not rename task",
        message: null,
        source: "Task tabs",
      }),
    );
  });

  it("does not swallow a rejection that is not the session ending", async () => {
    const capture = captureUnhandledRejections();
    try {
      settleEpicTitleWrite(Promise.reject(new Error("bridge exploded")), {
        onCommitted: () => {},
        source: "test",
        handle,
      });
      await drainRejections();
      // A blanket catch would hide real failures too.
      expect(capture.seen).toHaveLength(1);
    } finally {
      capture.stop();
    }
  });
});

describe("settleDetachedEpicTitleCommit", () => {
  afterEach(() => {
    vi.mocked(reportableErrorToast).mockClear();
  });

  it("reports a pre-dispatch fault instead of leaving it unhandled", async () => {
    const capture = captureUnhandledRejections();
    try {
      settleDetachedEpicTitleCommit(
        // callOrNullOnTeardown maps bridge disposal to null but rethrows
        // decode errors and worker faults.
        Promise.reject(new Error("worker threw")),
        "Task tabs",
      );
      await drainRejections();

      // The void commit callback must report the fault and handle rejection.
      expect(capture.seen).toEqual([]);
      expect(reportableErrorToast).toHaveBeenCalledWith(
        "Couldn't rename task.",
        undefined,
        expect.objectContaining({ source: "Task tabs" }),
      );
    } finally {
      capture.stop();
    }
  });

  it("treats the session ending as cancellation: no toast", async () => {
    const capture = captureUnhandledRejections();
    try {
      settleDetachedEpicTitleCommit(
        Promise.reject(new EpicSessionEndedError("disposed")),
        "Task tabs",
      );
      await drainRejections();

      // Host replacement during a rename must not trigger a failure toast.
      expect(capture.seen).toEqual([]);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    } finally {
      capture.stop();
    }
  });

  it("stays silent for a commit that resolves", async () => {
    settleDetachedEpicTitleCommit(Promise.resolve(), "Task tabs");
    await drainRejections();
    expect(reportableErrorToast).not.toHaveBeenCalled();
  });
});
