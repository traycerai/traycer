// The harness installs the desktop bridge before the stores load: keep it first.
import {
  main,
  mount,
  publishAccountBinding,
  recoveryDraftIdOf,
  seedStagelessConfirmedMarked,
  syncCount,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";

/** How long a give-back main did not finish waits before it asks again. */
const RETRY_MS = 30_000;

describe("a confirmed marked send whose stage is gone", () => {
  it("goes back to Drafts with no sandbox through main, once", async () => {
    const row = await seedStagelessConfirmedMarked();
    publishAccountBinding();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.get(recoveryDraftIdOf(row.id))?.destination).toBeNull();
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(main.returnReasons).toHaveLength(1);
    expect(syncCount("return-driver")).toBe(1);
  });

  it("asks main again only after the wait while main cannot tell, then goes back", async () => {
    const row = await seedStagelessConfirmedMarked();
    publishAccountBinding();
    main.script("return-driver", "uncertain", false);
    main.script("return-driver", "uncertain", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    for (const attempt of [1, 2]) {
      await main.whenAsked("return-driver", attempt);
      await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
      expect(syncCount("return-driver")).toBe(attempt);
      expect(main.commits).toBe(0);
      await act(() => vi.advanceTimersByTimeAsync(1));
    }

    await main.whenAsked("finish", 1);
    expect(syncCount("return-driver")).toBe(3);
    expect(main.commits).toBe(1);
    expect(main.drafts.get(recoveryDraftIdOf(row.id))?.destination).toBeNull();
    expect(main.raw(row.pendingKey)).toBe("null");
  });
});
