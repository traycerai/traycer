import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { describe, expect, it } from "vitest";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { SandboxSetupTranscript } from "../sandbox-setup-transcript-context";
import {
  setupTranscriptLayout,
  setupTranscriptRows,
} from "../sandbox-setup-transcript-model";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type {
  SetupCardViewModel,
  SetupCardWorkspace,
} from "@/components/chat/segments/setup-card-segment";
import { sandboxSetupToolSwitch } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";

function setupMessage(workspace: SetupCardWorkspace): ChatMessageModel {
  const card: SetupCardViewModel = {
    aggregate: {
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      state: workspace.state,
    },
    workspaces: [workspace],
    createdAt: 10,
    isActive: true,
  };
  return {
    ...makeMessageAt(1, "system", 10),
    segments: [
      {
        id: "setup-card-1",
        kind: "setup-card",
        model: card,
        viewTabId: "tab-1",
        anchorMessageId: null,
        isGenesisPin: false,
      },
    ],
  };
}

function failedRepositories(
  message: ChatMessageModel,
  binding: WorktreeBinding | null,
): ReadonlySet<string> | null {
  let received: ReadonlySet<string> | null = null;
  const transcript: SandboxSetupTranscript = {
    cards: (failed) => {
      received = failed;
      return null;
    },
    binding,
    toolSwitches: [],
  };
  setupTranscriptRows(
    setupTranscriptLayout(
      [
        {
          kind: "hydrated",
          key: message.id,
          ordinal: 0,
          model: message,
          part: null,
        },
      ],
      transcript,
      null,
    ),
  );
  return received;
}

function failedWorkspace(
  retryFolderIntent: SetupCardWorkspace["retryFolderIntent"],
  state: SetupCardWorkspace["state"],
): SetupCardWorkspace {
  return {
    workspacePath: "/repo",
    label: "repo",
    state,
    failureUnsettled: state === "failed",
    setupExitCode: state === "failed" ? 1 : null,
    terminalSessionId: null,
    worktreePath: "/worktrees/repo",
    branch: "feature",
    errorMessage: state === "failed" ? "setup failed" : null,
    retryFolderIntent,
  };
}

const repoIntent: NonNullable<SetupCardWorkspace["retryFolderIntent"]> = {
  kind: "worktree",
  workspacePath: "/repo",
  repoIdentifier: { owner: "Org", repo: "Failed" },
  isPrimary: true,
  branch: {
    type: "new",
    name: "feature",
    source: "main",
    carryUncommittedChanges: false,
  },
  scripts: null,
};

describe("setupTranscriptRows failed repository context", () => {
  it("suppresses only the failed repository description before its binding arrives", () => {
    const failed = failedRepositories(
      setupMessage(failedWorkspace(repoIntent, "failed")),
      null,
    );

    expect(failed).toEqual(new Set(["org/failed"]));
  });

  it("uses a later worktree binding and restores the offer after Retry succeeds", () => {
    const binding: WorktreeBinding = {
      entries: [
        {
          workspacePath: "/repo",
          mode: "worktree",
          repoIdentifier: { owner: "Org", repo: "Failed" },
          worktreePath: "/worktrees/repo",
          branch: "feature",
          isPrimary: true,
          isImported: false,
          setupState: "failed",
          setupTerminalSessionId: null,
          setupExitCode: 1,
          setupFailedAt: 10,
          createdAt: 0,
        },
      ],
    };
    expect(
      failedRepositories(
        setupMessage(failedWorkspace(null, "failed")),
        binding,
      ),
    ).toEqual(new Set(["org/failed"]));
    expect(
      failedRepositories(setupMessage(failedWorkspace(null, "ready")), binding),
    ).toEqual(new Set());
  });
});

describe("setup transcript tool switches", () => {
  it("places switches before the first later row and keeps only the latest duplicate", () => {
    const message = setupMessage(failedWorkspace(null, "ready"));
    const replacement = {
      ...sandboxSetupToolSwitch,
      createdAt: 10,
      changes: [{ tool: "node", previous: "20.0.0", current: "22.0.0" }],
    };
    const afterRow = {
      ...sandboxSetupToolSwitch,
      switchId: "switch-after",
      createdAt: 11,
    };
    const result = setupTranscriptRows(
      setupTranscriptLayout(
        [
          {
            kind: "hydrated",
            key: message.id,
            ordinal: 0,
            model: message,
            part: null,
          },
        ],
        {
          cards: null,
          binding: null,
          toolSwitches: [
            { ...sandboxSetupToolSwitch, createdAt: 5 },
            replacement,
            afterRow,
          ],
        },
        null,
      ),
    );

    expect([...result.beforeRows.entries()]).toEqual([
      [message.id, [replacement]],
    ]);
    expect(result.footer).toEqual([afterRow]);
  });
});

describe("setup cards once their worktree row is cold", () => {
  const cardMarker = "setup cards";
  const transcript: SandboxSetupTranscript = {
    cards: () => cardMarker,
    binding: null,
    toolSwitches: [],
  };
  const message = setupMessage(failedWorkspace(null, "ready"));
  const hydrated: TranscriptListRow = {
    kind: "hydrated",
    key: message.id,
    ordinal: 0,
    model: message,
    part: null,
  };
  const coldRow: TranscriptListRow = {
    kind: "placeholder",
    key: message.id,
    ordinal: 0,
    entry: null,
    provenance: "index",
  };

  it("names the hydrated row the cards follow", () => {
    const result = setupTranscriptRows(
      setupTranscriptLayout([hydrated], transcript, null),
    );

    expect(result.worktreeKey).toBe(message.id);
    expect(result.afterWorktree).toEqual({
      rowKey: message.id,
      content: cardMarker,
    });
  });

  it("leaves the cards to the placeholder's reserved height instead of moving them to the header", () => {
    const result = setupTranscriptRows(
      setupTranscriptLayout([coldRow], transcript, message.id),
    );

    expect(result.header).toBeNull();
    expect(result.afterWorktree).toBeNull();
    expect(result.worktreeKey).toBe(message.id);
  });

  it("moves the cards to the header when the remembered row is gone from the list", () => {
    const result = setupTranscriptRows(
      setupTranscriptLayout([coldRow], transcript, "other-row"),
    );

    expect(result.header).toBe(cardMarker);
    expect(result.afterWorktree).toBeNull();
    expect(result.worktreeKey).toBeNull();
  });

  it("puts the cards in the header when no row ever carried them", () => {
    const result = setupTranscriptRows(
      setupTranscriptLayout([coldRow], transcript, null),
    );

    expect(result.header).toBe(cardMarker);
    expect(result.worktreeKey).toBeNull();
  });
});
