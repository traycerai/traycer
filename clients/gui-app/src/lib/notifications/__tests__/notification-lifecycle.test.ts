import { describe, expect, it } from "vitest";
import {
  classifyNotificationLifecycle,
  type NotificationLifecycleInput,
} from "@/lib/notifications/notification-lifecycle";

function input(
  overrides: Partial<NotificationLifecycleInput> &
    Pick<NotificationLifecycleInput, "source" | "severity">,
): NotificationLifecycleInput {
  return {
    readAt: null,
    ...overrides,
  };
}

describe("classifyNotificationLifecycle", () => {
  it("places unresolved host needs_action rows in attention as blocking", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "needs_action" }),
      ),
    ).toEqual({ section: "attention", tier: "blocking" });
  });

  it("places an unread cloud collab.invited row in attention as an invitation, and moves it to recent when read", () => {
    expect(
      classifyNotificationLifecycle(
        input({
          source: "cloud",
          severity: "needs_action",
          hostKind: "collab.invited",
        }),
      ),
    ).toEqual({ section: "attention", tier: "invitation" });
    expect(
      classifyNotificationLifecycle(
        input({
          source: "cloud",
          severity: "needs_action",
          hostKind: "collab.invited",
          readAt: 7,
        }),
      ),
    ).toEqual({ section: "recent" });
  });

  it("places unread host failures in attention as failure tier", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "failure", readAt: null }),
      ),
    ).toEqual({ section: "attention", tier: "failure" });
  });

  it("moves read host failures to recent immediately", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "failure", readAt: 50 }),
      ),
    ).toEqual({ section: "recent" });
  });

  it("places unread app-local failures in attention as failure tier", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "app-local", severity: "failure", readAt: null }),
      ),
    ).toEqual({ section: "attention", tier: "failure" });
  });

  it("moves read app-local failures to recent", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "app-local", severity: "failure", readAt: 99 }),
      ),
    ).toEqual({ section: "recent" });
  });

  it("keeps host done/info rows in recent even when unread", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "done", readAt: null }),
      ),
    ).toEqual({ section: "recent" });
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "info", readAt: null }),
      ),
    ).toEqual({ section: "recent" });
  });

  it("moves read unresolved prompts to recent", () => {
    expect(
      classifyNotificationLifecycle(
        input({ source: "host", severity: "needs_action", readAt: 10 }),
      ),
    ).toEqual({ section: "recent" });
  });
});
