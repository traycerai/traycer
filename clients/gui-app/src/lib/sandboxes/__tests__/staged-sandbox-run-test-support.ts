import { afterEach, beforeEach, onTestFinished } from "vitest";

import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";

import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

import {
  harness as baseHarness,
  ScriptedDirectory,
  type Script,
} from "./staged-sandbox-run-harness";
import * as setupEvidence from "@/hooks/sandboxes/use-sandbox-setup-held";

export const RESTING = {
  kind: "existing",
  hostId: "host-resting",
  sandboxId: "sbx_resting",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
} satisfies StagedSandboxTarget;

const directories: ScriptedDirectory[] = [];

export function harness(overrides: Partial<Script>, wakeResult: boolean) {
  const built = baseHarness(overrides, wakeResult, 1_000_000);
  directories.push(built.directory);
  return built;
}

export function stagedSandboxRuns(currentSurface: () => string) {
  function run(fresh: boolean, deps: StagedSandboxRunDeps): Promise<void> {
    return runWithRequest(fresh, false, deps);
  }

  function runWithRequest(
    fresh: boolean,
    resume: boolean,
    deps: StagedSandboxRunDeps,
  ): Promise<void> {
    // A run starts from a send, made by a draft whose composer is mounted,
    // unless the case set up its own ask.
    const surfaceKey = currentSurface();
    const stage = readStagedSandbox(surfaceKey);
    if (stage !== null && !stage.sendTaken && !stage.openTerminal) {
      useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
      onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    }
    return runStagedSandbox(surfaceKey, fresh, { taskId: null, resume }, deps);
  }

  function stageOf() {
    const surfaceKey = currentSurface();
    const stage = readStagedSandbox(surfaceKey);
    if (stage === null) throw new Error("nothing staged");
    return stage;
  }

  return { run, runWithRequest, stageOf };
}

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLandingPanelStore.getState().resetForTests();
});

afterEach(() => {
  setupEvidence.useSetupAfter.setState(new Map(), true);
  while (directories.length > 0) directories.pop()?.dispose();
});
