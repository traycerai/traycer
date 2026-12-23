import { mkdir } from "node:fs/promises";
import {
  acquireUpdateAttemptLock,
  commitAttemptMutation,
} from "@traycer-clients/shared/host-update";
import {
  writeSupervisorRecords,
  type SupervisorRunState,
  type SupervisorRecords,
} from "../../lifecycle-files";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";

export async function writeParkedAttempt(hostHomeDir: string): Promise<void> {
  await mkdir(hostHomeDir, { recursive: true });
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir,
    reason: "test-park-fixture",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`expected test attempt lock, got ${acquired.kind}`);
  }

  try {
    const created = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "create",
        request: {
          targetVersion: "1.7.0",
          trigger: "manual",
          action: "start",
          expected: null,
          newAttemptId: "test-parked-attempt",
          initialPhase: "downloading",
          initialContinuation: null,
          claim: null,
          nowIso: "2026-01-01T00:00:00.000Z",
        },
      },
    });
    if (created.kind !== "committed") {
      throw new Error(`expected test attempt create, got ${created.kind}`);
    }

    const parked = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "advance",
        held: created.identity,
        advance: {
          phase: "waiting-for-work",
          continuation: "resume-apply",
          progress: null,
          error: null,
          claimRefresh: null,
          verification: null,
          nowIso: "2026-01-01T00:01:00.000Z",
        },
      },
    });
    if (parked.kind !== "committed") {
      throw new Error(`expected test attempt park, got ${parked.kind}`);
    }
  } finally {
    await acquired.handle.release();
  }
}

export async function writeSupervisorFixture(
  environment: "dev" | "production",
): Promise<void> {
  await writeSupervisorRecordsFixture(environment, 4242, "foreground", null);
}

export async function writeSupervisorRecordsFixture(
  environment: "dev" | "production",
  pid: number,
  admission: SupervisorRunState["admission"],
  identity: ProcessStartIdentity | null,
): Promise<void> {
  const now = new Date().toISOString();
  const records = {
    record: {
      v: 1,
      pid,
      cliVersion: "1.0.0",
      capabilities: [],
      startedAt: now,
    },
    runState: {
      v: 1,
      supervisorPid: pid,
      supervisorStartIdentity: identity,
      admission,
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: now,
    },
  } satisfies SupervisorRecords;
  await writeSupervisorRecords(environment, records);
}
