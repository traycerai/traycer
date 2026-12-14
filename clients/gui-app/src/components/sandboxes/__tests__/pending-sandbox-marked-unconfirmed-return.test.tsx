// The harness installs the desktop bridge before the stores load: keep it first.
import {
  main,
  mount,
  publishAccountBinding,
  endLanding,
  recoveryDraftIdOf,
  reloadFromMain,
  seedUnconfirmedMarked,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";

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
});
