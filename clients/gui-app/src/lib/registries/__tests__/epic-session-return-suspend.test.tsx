/** The real return wait observes the runner host's system lifecycle edges. */
import { beforeEach, describe, expect, it } from "vitest";
import { act, waitFor } from "@testing-library/react";
import type {
  SystemResumeEvent,
  SystemSuspendCause,
} from "@traycer-clients/shared/platform/runner-host";
import {
  installEpicSessionControllerEnvironment,
  type EpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  documentParagraphs,
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyAll,
  keyWords,
  openAllOnPool,
  sendFirstBatch,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

function createShell() {
  const suspended = new Set<(cause: SystemSuspendCause) => void>();
  const resumed = new Set<(event: SystemResumeEvent) => void>();
  return {
    runnerHost: {
      onSystemSuspended: (handler: (cause: SystemSuspendCause) => void) => {
        suspended.add(handler);
        return { dispose: () => suspended.delete(handler) };
      },
      onSystemResumed: (handler: (event: SystemResumeEvent) => void) => {
        resumed.add(handler);
        return { dispose: () => resumed.delete(handler) };
      },
    },
    suspend: (cause: SystemSuspendCause): void => {
      act(() => {
        for (const handler of [...suspended]) handler(cause);
      });
    },
    resume: (event: SystemResumeEvent): void => {
      act(() => {
        for (const handler of [...resumed]) handler(event);
      });
    },
  };
}

const AWAKE: SystemResumeEvent = {
  backgroundedForMs: null,
  screenLocked: false,
};
const LOCKED: SystemResumeEvent = {
  backgroundedForMs: null,
  screenLocked: true,
};

describe("epic session return pause on runner system lifecycle", () => {
  useWaitRigHooks();
  let shell = createShell();

  beforeEach(() => {
    shell = createShell();
    const environment: EpicSessionControllerEnvironment = {
      ...defaultTestEpicSessionEnvironment(),
      runnerHost: shell.runnerHost,
    };
    installEpicSessionControllerEnvironment(environment);
  });

  async function openPausedReturn(name: string) {
    const rig = await openAllOnPool(name, 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.poolAnswers(artifactId);
    return { rig, artifactId, word };
  }

  async function typeAndExpectPoolAck(
    rig: WaitRig,
    artifactId: string,
    word: () => string,
  ): Promise<void> {
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId)).toBe(1);
    await rig.poolAnswers(artifactId);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      rig.shown(artifactId),
    );
  }

  it("does not pause a return wait created while already suspended, until resume", async () => {
    shell.suspend("background");
    const { rig, artifactId, word } = await openPausedReturn("suspend-first");

    await typeAndExpectPoolAck(rig, artifactId, word);

    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "outstanding before wake").toBe(1);
    shell.resume(AWAKE);
    await rig.flush();
    await rig.poolAnswers(artifactId);
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "paused after resume").toBe(0);
  });

  it("keeps the pool sending through a locked wake and pauses again at unlock", async () => {
    const { rig, artifactId, word } = await openPausedReturn("locked-wake");
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "held before lock").toBe(0);

    shell.suspend("locked");
    await rig.flush();
    expect(rig.poolTakes(artifactId), "sent when locked").toBe(1);
    await rig.poolAnswers(artifactId);

    shell.resume(LOCKED);
    await typeAndExpectPoolAck(rig, artifactId, word);

    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "outstanding before wake").toBe(1);
    shell.resume(AWAKE);
    await rig.flush();
    await rig.poolAnswers(artifactId);
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "paused after unlock").toBe(0);
  });
});
