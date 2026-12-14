// The harness installs the desktop bridge before the stores load: keep it first.
import {
  main,
  mocks,
  mount,
  publishAccountBinding,
  endLanding,
  recoveryDraftIdOf,
  reloadFromMain,
  seedUnconfirmedMarked,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";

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

  it("keeps a send whose task exists on its own host, with no draft", async () => {
    // Any other host never held the task and would answer absent.
    mocks.taskLookup = "found";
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
    expect(main.drafts.size).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");
    // Its task holds the message: the strip offers nothing to take it back.
    expect(screen.queryByTestId("pending-sandbox-send")).toBeNull();
    expect(screen.queryByTestId("sandbox-refusal-cancel")).toBeNull();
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
