import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { CallVoiceNotice } from "../call-voice-notice";

beforeEach(() => {
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});
afterEach(cleanup);

describe("the in-call voice notice", () => {
  it("says the voice may change on a connection that keeps none", () => {
    useVoiceSessionStore.setState({ phase: "connecting" });
    useVoiceSessionStore.getState().setVoiceNotice({ kind: "may-change" });
    render(<CallVoiceNotice />);

    expect(
      screen.getByText(
        "This connection uses the default voice; it may change when reconnecting.",
      ),
    ).toBeTruthy();
  });
});
