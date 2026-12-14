// The harness installs the desktop bridge before the stores load: keep it first.
import {
  main,
  mount,
  publishAccountBinding,
  recoveryDraftIdOf,
  seedStagelessConfirmedMarked,
  syncCount,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";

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
});
