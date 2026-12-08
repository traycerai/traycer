import { afterEach, describe, it, vi } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  exerciseFirstOpenAnswersLate,
  exerciseMountedMove,
  exerciseMoveToSlowComputer,
  exerciseNoHostAvailable,
} from "./epic-shell-typing-fixture";

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the document mounted after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal"));
  it("keeps the document mounted when retargeting after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal-retarget"));
  it("keeps the document mounted when a candidate worker dies", () =>
    exerciseMountedMove("slow-pool-worker-fatal"));
  it("finishes a first open on Traycer cloud that answers after the deadline, with no Retry", () =>
    exerciseFirstOpenAnswersLate());
  it("keeps the displayed task and finishes a move to a computer that answers after the deadline", () =>
    exerciseMoveToSlowComputer());
  it("keeps the canvas usable, the editor focused and the keys landing while no host is available", () =>
    exerciseNoHostAvailable());
});
