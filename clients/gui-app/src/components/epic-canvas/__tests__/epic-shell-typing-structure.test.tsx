import { afterEach, describe, it, vi } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { exerciseMountedMove } from "./epic-shell-typing-fixture";

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the document mounted when the pool is fenced", () =>
    exerciseMountedMove("pool-fenced-deadline", undefined));
  it("keeps the document mounted when the first pool answers at 14 seconds", () =>
    exerciseMountedMove("slow-pool-14s", undefined));
  it("keeps the document mounted when the first pool answers at 16 seconds", () =>
    exerciseMountedMove("slow-pool-16s", undefined));
  it("keeps the document mounted when the second pool answers at 40 seconds", () =>
    exerciseMountedMove("slow-pool-40s", undefined));
});
