import { afterEach, describe, it, vi } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { exerciseMountedMove } from "./epic-shell-typing-fixture";

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the document mounted until viewer access arrives", () =>
    exerciseMountedMove("viewer", undefined));
  it("keeps the document mounted until deletion arrives", () =>
    exerciseMountedMove("deletion", undefined));
});
