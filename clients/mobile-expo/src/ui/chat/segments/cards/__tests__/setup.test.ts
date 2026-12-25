import { describe, expect, it, vi } from "vitest";
import type {
  SetupCardViewModel,
  SetupCardWorkspace,
} from "@/components/chat/segments/setup-card-segment";
import { isLive, setupDetail, setupTitle } from "../setup";

// The hooks beside this logic reach React Native.
vi.mock("../../context", () => ({}));
vi.mock("../../../../../live/directory/rpc", () => ({}));

function workspace(
  state: SetupCardWorkspace["state"],
  overrides: Partial<SetupCardWorkspace>,
): SetupCardWorkspace {
  return {
    workspacePath: "/work/repo",
    label: "repo",
    state,
    failureUnsettled: state === "failed",
    setupExitCode: null,
    terminalSessionId: null,
    worktreePath: null,
    branch: null,
    errorMessage: null,
    retryFolderIntent: null,
    ...overrides,
  };
}

function card(
  state: SetupCardViewModel["aggregate"]["state"],
  isActive: boolean,
  workspaces: readonly SetupCardWorkspace[],
): SetupCardViewModel {
  return {
    aggregate: {
      epicId: "epic",
      ownerId: "owner",
      ownerKind: "chat",
      state,
    },
    workspaces,
    createdAt: 0,
    isActive,
  };
}

const notMade = workspace("failed", {
  retryFolderIntent: {
    kind: "worktree",
    scripts: null,
    workspacePath: "/work/repo",
    repoIdentifier: null,
    isPrimary: true,
    branch: {
      type: "new",
      name: "feature",
      source: "main",
      carryUncommittedChanges: false,
    },
  },
});

describe("setupTitle", () => {
  it("says creation failed, even among several worktrees", () => {
    expect(
      setupTitle(card("failed", true, [notMade, workspace("ready", {})])),
    ).toBe("Worktree creation failed");
  });

  it("tells a failed setup from a failed creation", () => {
    expect(setupTitle(card("failed", true, [workspace("failed", {})]))).toBe(
      "Setup failed",
    );
  });

  it("does not call a stranded window still setting up", () => {
    const stranded = [workspace("setting-up", {})];
    expect(setupTitle(card("setting-up", true, stranded))).toBe(
      "Setting up worktree",
    );
    expect(setupTitle(card("setting-up", false, stranded))).toBe(
      "Worktree setup incomplete",
    );
  });
});

describe("setupDetail", () => {
  it("counts only ready workspaces as done", () => {
    expect(
      setupDetail(
        card("failed", true, [
          workspace("ready", {}),
          workspace("failed", {}),
          workspace("cancelled", {}),
        ]),
      ),
    ).toBe("1 of 3 done");
  });

  it("shows a failed script's exit code, and none where there is none", () => {
    expect(
      setupDetail(
        card("failed", true, [workspace("failed", { setupExitCode: 0 })]),
      ),
    ).toBe("repo (exit 0)");
    expect(setupDetail(card("failed", true, [notMade]))).toBe("repo");
  });
});

describe("isLive", () => {
  it.each<SetupCardWorkspace["state"]>(["creating", "setting-up"])(
    "is live only in the open window while %s",
    (state) => {
      const workspaces = [workspace("ready", {}), workspace(state, {})];
      expect(isLive(card(state, true, workspaces))).toBe(true);
      expect(isLive(card(state, false, workspaces))).toBe(false);
    },
  );

  it("is over once every workspace has ended", () => {
    expect(
      isLive(
        card("failed", true, [workspace("ready", {}), workspace("failed", {})]),
      ),
    ).toBe(false);
  });
});
