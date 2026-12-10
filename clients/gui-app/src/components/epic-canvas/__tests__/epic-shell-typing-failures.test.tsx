import { afterEach, describe, it, vi } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { exerciseMountedMove } from "./epic-shell-typing-fixture";

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the document mounted after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal"));
  it("keeps the document mounted when retargeting after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal-retarget"));
  it("keeps the document mounted when a candidate worker dies", () =>
    exerciseMountedMove("slow-pool-worker-fatal"));
});
