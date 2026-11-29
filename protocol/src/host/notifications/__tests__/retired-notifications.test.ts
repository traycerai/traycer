import { describe, expect, it } from "vitest";
import {
  RETIRED_HOST_NOTIFICATION_KINDS,
  RETIRED_HOST_OPERATIONS,
  SILENT_HOST_NOTIFICATION_KINDS,
  UNCOUNTED_HOST_NOTIFICATION_KINDS,
  isAnnouncedHostNotification,
  isCountedHostNotification,
  isRetiredHostNotification,
  type HostNotificationKind,
} from "@traycer/protocol/host/notifications/contracts";
import {
  HOST_OPERATION_BOT_REPLY,
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  HOST_OPERATION_WORKTREE_DELETION,
} from "@traycer/protocol/host/notifications/payloads";

/**
 * The one read and announce policy. Each case names the row the predicate
 * decides, and the cloud entry id a host row does not have.
 */

const RETIRED_KINDS = [
  "environment.apply.failed",
  "sandbox.notice",
  "environment.move.stalled",
  "team.pods.full",
  "team.member.removed",
  "team.member.joined",
  "team.policy.unapplied",
  "team.policy.authority_expired",
  "team.installing_admin.gone",
  "team.plan.unlinked",
  "team.host.returned",
  "secret.export.minted",
  "secret.rotated",
  "secret.removed",
  "notification.hooks.removed",
] as const satisfies readonly HostNotificationKind[];

const RETIRED_OPERATIONS = [
  HOST_OPERATION_WORKTREE_DELETION,
  HOST_OPERATION_WORKTREE_AUTO_CLEANUP,
  "session.import.outputs",
  "provider.pack.update_available",
  "provider.pack.security_floor",
  "provider.pack.pin_lifecycle",
] as const;

const SILENT_KINDS = [
  "team.role.changed",
  "access.readonly.retired",
  "task.invited",
] as const satisfies readonly HostNotificationKind[];

const AGENT_ROW = {
  kind: "agent.stopped",
  payload: { outcome: "completed" },
} as const;

describe("isRetiredHostNotification", () => {
  it("retires every retired kind, and nothing else by kind alone", () => {
    expect([...RETIRED_HOST_NOTIFICATION_KINDS].sort()).toEqual(
      [...RETIRED_KINDS].sort(),
    );
    for (const kind of RETIRED_KINDS) {
      expect(isRetiredHostNotification({ kind, payload: {} }, null)).toBe(true);
    }
    expect(isRetiredHostNotification(AGENT_ROW, null)).toBe(false);
  });

  it("retires host.operation.finished by its operation, not by the kind", () => {
    expect([...RETIRED_HOST_OPERATIONS].sort()).toEqual(
      [...RETIRED_OPERATIONS].sort(),
    );
    for (const operation of RETIRED_OPERATIONS) {
      expect(
        isRetiredHostNotification(
          { kind: "host.operation.finished", payload: { operation } },
          null,
        ),
      ).toBe(true);
    }
    expect(
      isRetiredHostNotification(
        {
          kind: "host.operation.finished",
          payload: { operation: HOST_OPERATION_BOT_REPLY },
        },
        null,
      ),
    ).toBe(false);
    expect(
      isRetiredHostNotification(
        { kind: "host.operation.finished", payload: {} },
        null,
      ),
    ).toBe(false);
  });

  it("retires a sandbox cloud entry id for any kind, and a host row for none", () => {
    expect(
      isRetiredHostNotification(AGENT_ROW, "sandbox-resting:sbx-1:7d"),
    ).toBe(true);
    expect(isRetiredHostNotification(AGENT_ROW, null)).toBe(false);
  });
});

describe("isAnnouncedHostNotification", () => {
  it("stays quiet for a silent kind, including a task invitation", () => {
    expect([...SILENT_HOST_NOTIFICATION_KINDS].sort()).toEqual(
      [...SILENT_KINDS].sort(),
    );
    for (const kind of SILENT_KINDS) {
      expect(isAnnouncedHostNotification({ kind, payload: {} }, null)).toBe(
        false,
      );
    }
  });

  it("stays quiet for a retired row and announces an ordinary agent row", () => {
    for (const kind of RETIRED_KINDS) {
      expect(isAnnouncedHostNotification({ kind, payload: {} }, null)).toBe(
        false,
      );
    }
    expect(
      isAnnouncedHostNotification(AGENT_ROW, "sandbox-resting:sbx-1:7d"),
    ).toBe(false);
    expect(isAnnouncedHostNotification(AGENT_ROW, null)).toBe(true);
  });
});

describe("isCountedHostNotification", () => {
  it("leaves a task invitation uncounted and counts every other kind", () => {
    expect([...UNCOUNTED_HOST_NOTIFICATION_KINDS]).toEqual(["task.invited"]);
    expect(isCountedHostNotification({ kind: "task.invited" })).toBe(false);
    expect(isCountedHostNotification(AGENT_ROW)).toBe(true);
    expect(isCountedHostNotification({ kind: "kind.not.on.the.wire" })).toBe(
      true,
    );
  });
});
