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

  it("keeps a send whose task exists, with no draft", async () => {
    mocks.taskLookup = "found";
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();
    await waitFor(() => {
      expect(mocks.taskLookups).toBe(1);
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
      expect(mocks.taskLookups).toBe(1);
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
});
