import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { CourierPendingApprovalCards } from "@/components/courier/courier-pending-cards";
import {
  CHAT_ID,
  EPIC_ID,
  createHarness,
  emitSnapshot,
  type ChatTileHarness,
} from "@/components/epic-canvas/renderers/__tests__/chat-tile-test-support";
import { approvalDecisionsInFlight } from "@/stores/chats/chat-session-store";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";

afterEach(() => {
  cleanup();
});

// A soft judge refusal of a named action, so the card offers "Always allow".
const APPROVAL = chatApprovalStateSchema.parse({
  approvalId: "approval-1",
  toolName: "bash",
  description: "Run a shell command",
  input: { command: "git push --force" },
  requestedAt: 1,
  kind: "tool",
  planId: null,
  actions: [],
  reason: {
    rule: "Force Push",
    text: "This rewrites remote history.",
    tier: "soft",
  },
  reviewing: null,
});

/** The card over a real chat session store, wired as the chat tile wires it. */
function Cards(props: {
  readonly harness: ChatTileHarness;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}) {
  const store = props.harness.handle.store;
  const pendingActions = store((state) => state.pendingActions);
  const acceptedActions = store((state) => state.acceptedActions);
  return (
    <CourierPendingApprovalCards
      approvals={[APPROVAL]}
      canAct
      decisionsInFlight={approvalDecisionsInFlight(
        pendingActions,
        acceptedActions,
      )}
      onDecision={(approvalId, approved) => {
        store.getState().approvalDecision(approvalId, { approved });
      }}
      ruleDraftWorkspace={{ remote: "traycerai/traycer", branch: "feature/x" }}
      onOpenSettings={props.onOpenSettings}
      highlightedApprovalId={null}
      highlightGeneration={0}
    />
  );
}

function renderCards(
  onOpenSettings: (opts: TabHostSettingsOpts) => void,
): ChatTileHarness {
  const harness = createHarness();
  emitSnapshot(harness.callbacks(), [], []);
  render(<Cards harness={harness} onOpenSettings={onOpenSettings} />);
  return harness;
}

/** What each decision frame the card sent says: allowed or denied. */
function decisionsSent(harness: ChatTileHarness): boolean[] {
  return harness.sent.flatMap((frame) =>
    frame.kind === "approvalDecision" ? [frame.decision.approved] : [],
  );
}

function buttonsEnabled(): boolean[] {
  return ["Deny", "Always allow", "Allow once"].map(
    (name) => !screen.getByRole("button", { name }).matches(":disabled"),
  );
}

function answerLastDecision(
  harness: ChatTileHarness,
  status: "accepted" | "rejected",
): void {
  const frame = harness.sent.at(-1);
  if (frame === undefined || frame.kind !== "approvalDecision") {
    throw new Error("expected a decision frame");
  }
  act(() => {
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: frame.clientActionId,
      action: frame.kind,
      status,
      reason:
        status === "rejected"
          ? "The approval request is no longer pending."
          : null,
      code: status === "rejected" ? "APPROVAL_NOT_FOUND" : null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

describe("a bot chat's approval card", () => {
  it("sends one decision for two clicks, and takes no other until the host answers", () => {
    const harness = renderCards(vi.fn());

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));

    expect(decisionsSent(harness)).toEqual([true]);
    expect(buttonsEnabled()).toEqual([false, false, false]);
    answerLastDecision(harness, "accepted");
    expect(buttonsEnabled()).toEqual([false, false, false]);
  });

  it("gives the buttons back when the host refuses the decision", () => {
    const harness = renderCards(vi.fn());

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    expect(buttonsEnabled()).toEqual([false, false, false]);
    answerLastDecision(harness, "rejected");
    expect(buttonsEnabled()).toEqual([true, true, true]);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));

    expect(decisionsSent(harness)).toEqual([true, false]);
  });

  it("sends one decision and opens the rule once for two clicks on Always allow", () => {
    const onOpenSettings = vi.fn<(opts: TabHostSettingsOpts) => void>();
    const harness = renderCards(onOpenSettings);

    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));

    expect(decisionsSent(harness)).toEqual([true]);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
