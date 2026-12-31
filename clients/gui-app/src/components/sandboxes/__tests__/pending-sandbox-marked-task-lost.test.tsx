// The harness installs the desktop bridge before the stores load: keep it first.
import {
  main,
  publishAccountBinding,
  recoveryDraftIdOf,
  seedMarkedClaim,
  servedPending,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

describe("a marked claim whose task was deleted", () => {
  it("goes back to Drafts through main's task-deleted return", async () => {
    publishAccountBinding();
    const row = await seedMarkedClaim("sending", false);
    const pending = servedPending(row);
    if (
      typeof pending?.userId !== "string" ||
      typeof pending.epicId !== "string"
    )
      throw new Error("main serves no claimed record");

    tabCommandCoordinator.handleEpicAccessLoss(
      [pending.epicId],
      pending.userId,
    );

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.returnReasons).toEqual(["task-deleted"]);
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });
});
