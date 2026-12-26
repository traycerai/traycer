import { beforeEach, expect, it, vi } from "vitest";

/** A fresh module graph over the same Local Storage: a restart, or a second window. */
async function windowTells(): Promise<number> {
  vi.resetModules();
  let told = 0;
  const { tellMoveOnce } =
    await import("@/stores/task-move/task-move-told-store");
  tellMoveOnce("user-me", "task-1", "move-1", () => {
    told += 1;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return told;
}

beforeEach(() => window.localStorage.clear());

it("tells a move once over two windows or a restart", async () => {
  expect([await windowTells(), await windowTells()]).toEqual([1, 0]);
});
