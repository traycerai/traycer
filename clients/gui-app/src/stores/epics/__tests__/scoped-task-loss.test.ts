import { afterEach, describe, expect, it } from "vitest";
import {
  allowTask,
  beginTaskCheck,
  confirmTaskLoss,
  deferTaskCheck,
  bindTaskHome,
  taskTurnBlocked,
  taskBlocked,
  useScopedTaskLoss,
} from "../scoped-task-loss";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { useAuthStore } from "@/stores/auth/auth-store";

function entries() {
  return [...useScopedTaskLoss.getState().entries.values()];
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

afterEach(() => {
  useScopedTaskLoss.setState({ entries: new Map() });
  useAuthStore.getState().setSignedOut();
});

describe("scoped task loss", () => {
  it("blocks checks immediately, preserves sibling tasks and draft text through denial and recheck", () => {
    signIn("user-a");
    const check = beginTaskCheck("user-a", "task-a");
    const sibling = beginTaskCheck("user-a", "task-b");

    expect(taskBlocked("task-a")).toBe(true);
    expect(taskBlocked("task-b")).toBe(true);
    expect(confirmTaskLoss(check, ["  keep this draft text  "])).toBe(true);

    const denied = entries().find((entry) => entry.taskId === "task-a");
    expect(denied).toMatchObject({
      userId: "user-a",
      taskId: "task-a",
      status: "denied",
      drafts: ["  keep this draft text  "],
    });
    expect(taskBlocked("task-a")).toBe(true);
    expect(taskBlocked("task-b")).toBe(true);

    const recheck = beginTaskCheck("user-a", "task-a");
    expect(recheck.drafts).toEqual(["  keep this draft text  "]);
    expect(allowTask(recheck)).toBe(true);
    expect(taskBlocked("task-a")).toBe(false);
    expect(taskBlocked("task-b")).toBe(true);
    expect(entries()).toContainEqual(sibling);
  });

  it("does not let a replaced check or an older check override the newer denial", () => {
    signIn("user-a");
    const obsolete = beginTaskCheck("user-a", "task-a");
    const current = beginTaskCheck("user-a", "task-a");

    expect(confirmTaskLoss(obsolete, ["stale text"])).toBe(false);
    expect(allowTask(obsolete)).toBe(false);
    expect(confirmTaskLoss(current, ["current text"])).toBe(true);
    expect(confirmTaskLoss(obsolete, ["stale text"])).toBe(false);
    expect(allowTask(obsolete)).toBe(false);

    expect(taskBlocked("task-a")).toBe(true);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({
      status: "denied",
      drafts: ["current text"],
    });
  });

  it("distinguishes a failed first read from a confirmed denial without draft text", () => {
    signIn("user-a");
    deferTaskCheck(beginTaskCheck("user-a", "task-a"));
    expect(entries()[0].status).toBe("retry");
    confirmTaskLoss(beginTaskCheck("user-a", "task-a"), []);
    deferTaskCheck(beginTaskCheck("user-a", "task-a"));
    expect(entries()[0].status).toBe("denied");
  });

  it("allows Viewer work only while the bound home still grants it on a complete directory", () => {
    signIn("user-a");
    const home = directory.authorized[0];
    bindTaskHome("user-a", "task-a", home.environmentId);
    const grant = (capabilities: string[], directoryIncomplete: boolean) => {
      useAuthStore.setState({
        contextMetadata: {
          userId: "user-a",
          username: "A",
          ...(directoryIncomplete
            ? { directoryIncomplete: true as const }
            : {}),
          directory: directoryPageSchema.parse({
            ...directory,
            authorized: [{ ...home, role: "viewer", capabilities }],
          }),
        },
      });
    };
    grant(["read", "createWork"], false);
    expect(taskTurnBlocked("task-a")).toBe(false);
    grant(["read", "createWork"], true);
    expect(taskTurnBlocked("task-a")).toBe(true);
    grant(["read"], false);
    expect(taskTurnBlocked("task-a")).toBe(true);
    expect(taskTurnBlocked("task-b")).toBe(false);
  });

  it("invalidates outstanding checks on sign-out and viewer identity changes", () => {
    signIn("user-a");
    const beforeSignOut = beginTaskCheck("user-a", "task-a");

    useAuthStore.getState().setSignedOut();
    expect(entries()).toEqual([]);
    expect(confirmTaskLoss(beforeSignOut, ["signed out text"])).toBe(false);

    signIn("user-b");
    const beforeIdentityChange = beginTaskCheck("user-b", "task-b");
    signIn("user-c");

    expect(entries()).toEqual([]);
    expect(confirmTaskLoss(beforeIdentityChange, ["old identity text"])).toBe(
      false,
    );
    expect(taskBlocked("task-b")).toBe(false);
  });
});
