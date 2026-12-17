import { afterEach, describe, expect, it } from "vitest";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";

afterEach(() => {
  useAgentConversationFocus.setState({ targets: {} });
});

describe("agent conversation focus targets", () => {
  it("settles only the matching request and clears a target on a null open", () => {
    const focus = useAgentConversationFocus.getState().focus;
    const finish = useAgentConversationFocus.getState().finish;
    focus("tile", "older");
    const older = useAgentConversationFocus.getState().targets.tile;
    focus("tile", "newer");
    const newer = useAgentConversationFocus.getState().targets.tile;

    finish("tile", older.requestId);
    expect(useAgentConversationFocus.getState().targets.tile).toBe(newer);
    finish("tile", newer.requestId);
    expect(useAgentConversationFocus.getState().targets.tile).toBeUndefined();

    focus("tile", "stale");
    focus("tile", null);
    expect(useAgentConversationFocus.getState().targets.tile).toBeUndefined();
  });
});
