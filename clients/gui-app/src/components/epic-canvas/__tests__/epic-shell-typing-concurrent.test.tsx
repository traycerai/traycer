import { afterEach, describe, it, vi } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { exerciseMountedMove } from "./epic-shell-typing-fixture";

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("waits for manual Retry when the only candidate fails before the deadline", () =>
    exerciseMountedMove("slow-pool-early-local-failure", undefined));
  it("keeps focus and edits when a sibling admits the task after a local failure", () =>
    exerciseMountedMove("slow-pool-local-failure", undefined));
  it("keeps the editor writable through a scheduled retry after both attempts fail", () =>
    exerciseMountedMove("slow-pool-both-fail", undefined));
  it("shows task refusal and stops the silent sibling", () =>
    exerciseMountedMove("slow-pool-task-refusal", undefined));
});
