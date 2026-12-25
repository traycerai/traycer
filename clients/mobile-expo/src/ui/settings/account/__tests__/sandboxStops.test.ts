import { expect, it } from "vitest";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxLifecycleVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "../../../../../../gui-app/src/hooks/sandboxes/__tests__/sandbox-fixtures";
import { stopSignedInSandboxes } from "../sandboxStops";

const stopping: SandboxLifecycleVerbFetchResult = {
  kind: "ok",
  settled: false,
  state: "stopping",
};

function session(
  hostId: string,
  overrides: Partial<UserSessionListItem>,
): UserSessionListItem {
  return {
    familyId: `family-${hostId}`,
    clientKind: "sandbox",
    displayLabel: `label-${hostId}`,
    platform: null,
    appVersion: null,
    location: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    revoked: false,
    revokedAt: null,
    revokedBy: null,
    current: false,
    hostId,
    ...overrides,
  };
}

function row(
  hostId: string,
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return sandboxSummaryFixture({
    id: `id-${hostId}`,
    hostId,
    displayName: `name-${hostId}`,
    ...overrides,
  });
}

/** `rows` or `sessions` null makes that read fail. */
function account(
  rows: readonly SandboxSummary[] | null,
  sessions: readonly UserSessionListItem[] | null,
  answer: (id: string) => Promise<SandboxLifecycleVerbFetchResult>,
): Parameters<typeof stopSignedInSandboxes>[0] {
  return {
    sandboxes: async () => {
      if (rows === null) throw new Error("offline");
      return { kind: "ok", response: { sandboxes: [...rows] } };
    },
    sessions: async () => {
      if (sessions === null) throw new Error("offline");
      return sessions;
    },
    stopSandbox: answer,
  };
}

function refused(
  status: number,
  code: string,
): SandboxLifecycleVerbFetchResult {
  return {
    kind: "refused",
    status,
    code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

const stops = async () => stopping;

it("answers null when sessions cannot be read", async () => {
  await expect(
    stopSignedInSandboxes(account([row("a", {})], null, stops)),
  ).resolves.toBeNull();
});

it("without a sandbox list, names signed-in sandboxes or answers null", async () => {
  await expect(
    stopSignedInSandboxes(account(null, [], stops)),
  ).resolves.toBeNull();
  await expect(
    stopSignedInSandboxes(
      account(
        null,
        [session("a", {}), session("b", { displayLabel: null })],
        stops,
      ),
    ),
  ).resolves.toEqual(["label-a", "Unnamed sandbox"]);
});

it("names each sandbox whose stop failed, and not one that is gone", async () => {
  const answers: Record<string, SandboxLifecycleVerbFetchResult> = {
    "id-stopping": stopping,
    "id-gone": refused(404, SANDBOX_REFUSAL_CODE_NOT_FOUND),
    "id-refused": refused(409, "SANDBOX_BUSY"),
    "id-awake": { kind: "ok", settled: false, state: "awake" },
  };
  const hosts = ["stopping", "gone", "refused", "awake", "thrown", "unlisted"];
  await expect(
    stopSignedInSandboxes(
      account(
        hosts.filter((id) => id !== "unlisted").map((id) => row(id, {})),
        hosts.map((id) => session(id, {})),
        async (id) => {
          const answer = answers[id];
          if (answer === undefined) throw new Error("offline");
          return answer;
        },
      ),
    ),
  ).resolves.toEqual(["label-refused", "label-awake", "label-thrown"]);
});

it("names a waking agent sandbox that has no session yet", async () => {
  await expect(
    stopSignedInSandboxes(
      account(
        [
          row("waking", { state: "resuming" }),
          row("signed-in", { state: "starting" }),
          row("asleep", { state: "suspended" }),
          row("automation", { state: "creating", kind: "automation" }),
        ],
        [session("signed-in", {})],
        stops,
      ),
    ),
  ).resolves.toEqual(["name-waking"]);
});

it("skips revoked and non-sandbox sessions", async () => {
  await expect(
    stopSignedInSandboxes(
      account(
        null,
        [
          session("revoked", { revoked: true }),
          session("desktop", { clientKind: "desktop" }),
          session("hostless", { hostId: null }),
        ],
        stops,
      ),
    ),
  ).resolves.toBeNull();
});
