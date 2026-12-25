import "../../__tests__/storage";
import { expect, it, vi } from "vitest";
import { rowOf } from "../candidates";
import { ticksAfter } from "../session";
import { entry, TASKS } from "./fixtures";

// The real toast reaches React Native, and no tick shows one.
vi.mock("../../../shell/toast", () => ({ toast: vi.fn() }));

const row = (path: string, inUse: boolean) =>
  rowOf(entry(path, { inUse }), TASKS, []);

it("drops the tick of a worktree that became busy or went away", () => {
  const ticks = new Map([
    ["/started", true],
    ["/busy", true],
    ["/idle", false],
    ["/gone", true],
  ]);
  const before = [
    row("/started", false),
    row("/busy", true),
    row("/idle", false),
    row("/gone", false),
  ];
  const after = [
    row("/started", true),
    row("/busy", true),
    row("/idle", false),
  ];
  expect([...ticksAfter(ticks, before, after)]).toEqual([
    ["/busy", true],
    ["/idle", false],
  ]);
});
