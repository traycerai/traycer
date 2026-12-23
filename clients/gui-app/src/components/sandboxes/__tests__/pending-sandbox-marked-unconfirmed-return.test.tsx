// The harness installs the desktop bridge before the stores load: keep it first.
import {
  endLandingNeverIssued,
  main,
  mocks,
  mount,
  mountWithoutTask,
  receiptRecordedFor,
  seedUnconfirmedMarkedAt,
  publishAccountBinding,
  endLanding,
  recoveryDraftIdOf,
  reloadFromMain,
  seedMarkedClaim,
  seedUnconfirmedMarked,
  syncCount,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";

/** How long a held check or a lookup that could not tell waits before it asks again. */
const RETRY_MS = 30_000;

describe("an unconfirmed marked send its landing left behind", () => {
  it("goes back to Drafts after a reload, with its record gone", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("is dropped after a reload when main proves a later send took its draft", async () => {
    const row = await seedUnconfirmedMarked();
    const later = await seedMarkedClaim("sending", false);
    main.retiredSources.add(later.id);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.raw(row.pendingKey)).toBe("null");
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(false);
    expect(receiptRecordedFor(row.id)).toBeUndefined();
  });

  it("goes back to Drafts once the window's binding is published", async () => {
    const row = await seedUnconfirmedMarked();
    endLanding(row);
    await reloadFromMain();
    mount();
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    publishAccountBinding();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("stays with its landing while the landing finishes", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    mount();
    expect(main.raw(row.pendingKey)).not.toBe("null");

    endLanding(row);

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("goes back to Drafts with no sandbox when its stage is gone", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    main.setRaw(row.stageKey, "null");
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("confirms a send whose task exists on its own host, with no draft", async () => {
    // Any other host never held the task and would answer absent.
    mocks.taskLookup = "found";
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
        epicConfirmed: true,
      });
    });
    expect(mocks.taskLookups).toEqual(["task-host"]);
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
  });

  it("keeps a send while the lookup cannot tell, and returns it once the task is proven absent", async () => {
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();
    await waitFor(() => {
      expect(mocks.taskLookups).toEqual(["task-host"]);
    });
    // The lookup's answer settles inside React's flush.
    await act(() => Promise.resolve());
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    mocks.taskLookup = "confirmed-absent";
    publishAccountBinding();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });

  it("rechecks a send whose source absence main held, and returns it once main answers, with no host or binding change", async () => {
    mocks.taskLookup = "confirmed-absent";
    main.sourceAbsenceHeld = true;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    await main.whenAsked("unclaimed-source-absence", 1);
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
    // Held: nothing was issued, and main was asked only once so far.
    expect(syncCount("unclaimed-source-absence")).toBe(1);
    expect(mocks.taskLookups).toEqual([]);
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    main.sourceAbsenceHeld = false;
    await act(() => vi.advanceTimersByTimeAsync(1));

    await main.whenAsked("finish", 1);
    expect(syncCount("unclaimed-source-absence")).toBe(2);
    expect(mocks.taskLookups).toEqual(["task-host"]);
    expect(main.commits).toBe(1);
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("asks again after a wait when main holds the recorded return", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    main.holdPrepares(Number.POSITIVE_INFINITY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
    expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toHaveProperty(
      "returnRequested",
    );
    expect(main.drafts.size).toBe(0);

    main.holdPrepares(0);
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));

    await main.whenAsked("finish", 1);
    expect(main.commits).toBe(1);
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("keeps a send whose task host its record does not name", async () => {
    const row = await seedUnconfirmedMarked();
    main.setRaw(row.pendingKey, withoutTaskHost(main.raw(row.pendingKey)));
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();
    await act(() => Promise.resolve());

    expect(mocks.taskLookups).toEqual([]);
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");
  });

  it("returns a send whose create was never sent at once, with no host asked", async () => {
    // The task host cannot answer: the give-back must not need it.
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLandingNeverIssued(row);
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(mocks.taskLookups).toEqual([]);
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(receiptRecordedFor(row.id)).toBeDefined();
  });

  it("returns an issued send whose task host cannot tell once its deadline passed", async () => {
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarkedAt(Date.now() - 91_000);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });

  it("returns a send with no task tab shown", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mountWithoutTask();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });
});

/** A record written before sends named their task's host. */
function withoutTaskHost(raw: string | null): string {
  if (raw === null) throw new Error("no record to rewrite");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the record is not an object");
  Reflect.deleteProperty(parsed, "taskHostId");
  return JSON.stringify(parsed);
}
