import "./chat-tile-queue-edit-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import { codexGoal } from "@/components/chat/__tests__/codex-goal-fixture";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// The goal row through the real tile: the chat session store's `codexGoal`,
// the tile's view of it, its lower surfaces and the dock. The harness's
// snapshot carries no `codexGoal` key, as a host below `chat.subscribe@1.67`
// sends it.

let consoleError: MockInstance<typeof console.error> | null = null;

beforeEach(() => {
  resetQueueEditTileTest();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  consoleError = vi.spyOn(console, "error");
});

afterEach(() => {
  consoleError?.mockRestore();
  consoleError = null;
  cleanUpQueueEditTileTest();
});

function goalChanged(goal: CodexGoal | null): void {
  act(() => {
    chatHarness.callbacks().onCodexGoalChanged({
      kind: "codexGoalChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      codexGoal: goal,
    });
  });
}

async function renderLoadedTile(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });
}

describe("a Codex chat's goal in the chat tile", () => {
  it("draws no goal, and logs no error, for a host that never sends the key", async () => {
    await renderLoadedTile();

    expect(screen.queryByTestId("codex-goal-panel")).toBeNull();
    expect(screen.queryByTestId("chat-dock-chip-goal")).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("follows each codexGoalChanged frame, to another status and to none", async () => {
    useLayoutStore.getState().setRegionValues("goal", { size: "full" });
    await renderLoadedTile();

    goalChanged(codexGoal({ status: "active" }));
    await waitFor(() => {
      expect(screen.getByTestId("codex-goal-status").textContent).toBe(
        "Active",
      );
    });

    goalChanged(codexGoal({ status: "blocked" }));
    await waitFor(() => {
      expect(screen.getByTestId("codex-goal-status").textContent).toBe(
        "Blocked",
      );
    });

    goalChanged(null);
    await waitFor(() => {
      expect(screen.queryByTestId("codex-goal-panel")).toBeNull();
    });
  });
});
