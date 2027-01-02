import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  atlas,
  selectBillingAccount,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { VoiceOutcomeLine } from "../voice-ended-line";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../__tests__/buying-cases";

const shell = vi.hoisted((): { appStorefront: IAppStorefrontHost | null } => ({
  appStorefront: null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => shell,
  useRunnerHost: () => ({
    signInUrl: "https://calls.test/sign-in",
    openMicrophoneSettings: () => Promise.resolve(),
  }),
}));
const openLink = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

const CONFIRM_LINE =
  "We couldn't confirm the call's voice. Please start a new call.";
const CHANGED_LINE =
  "The call's sign-in session changed. Start a new call to continue.";
const UNAVAILABLE_LINE =
  "This call's voice is no longer available. Start a new call to choose another.";

beforeEach(() => {
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});
afterEach(() => {
  cleanup();
  openLink.mockClear();
  shell.appStorefront = null;
  leaveBuyingCase();
});

function outcomeLine(): string | null {
  return screen.getByTestId("voice-outcome-line").textContent;
}

describe("the voice outcome lines", () => {
  it("opens Personal billing from an ended call even with a team selected", () => {
    selectBillingAccount(atlas);
    useVoiceSessionStore.setState({ endReason: "credits" });
    render(<VoiceOutcomeLine />);
    fireEvent.click(screen.getByRole("button", { name: "Get credits" }));
    expect(openLink).toHaveBeenCalledWith(
      "https://calls.test/billing",
      "account",
      expect.anything(),
    );
  });

  it("says a refused opening could not confirm the call's voice", () => {
    useVoiceSessionStore.setState({ refusal: "voice-unconfirmed" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe(CONFIRM_LINE);
    expect(screen.getByTestId("voice-outcome").dataset["state"]).toBe(
      "refused",
    );
  });

  it("says an ended call could not confirm its voice", () => {
    useVoiceSessionStore.setState({ endReason: "voice-unconfirmed" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe(CONFIRM_LINE);
    expect(screen.getByTestId("voice-outcome").dataset["state"]).toBe("ended");
  });

  it("says an ended call's voice is no longer available", () => {
    useVoiceSessionStore.setState({ endReason: "voice-unavailable" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe(UNAVAILABLE_LINE);
  });

  it("says a refused opening's sign-in session changed", () => {
    useVoiceSessionStore.setState({ refusal: "session-changed" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe(CHANGED_LINE);
    expect(screen.getByTestId("voice-outcome").dataset["state"]).toBe(
      "refused",
    );
  });

  it("says an ended call's sign-in session changed", () => {
    useVoiceSessionStore.setState({ endReason: "session-changed" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe(CHANGED_LINE);
    expect(screen.getByTestId("voice-outcome").dataset["state"]).toBe("ended");
  });

  it("keeps its own line for a real account switch", () => {
    useVoiceSessionStore.setState({ endReason: "account" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe("Call ended when you switched accounts.");
  });

  it("says calls are not available when the deployment offers none", () => {
    useVoiceSessionStore.setState({ refusal: "calls-unavailable" });
    render(<VoiceOutcomeLine />);

    expect(outcomeLine()).toBe("Calls are not available right now.");
    expect(screen.getByTestId("voice-outcome").dataset["state"]).toBe(
      "refused",
    );
  });

  it.each(BUYING_CASES)(
    "says on $name only what that place may about a call that needs credits",
    (buyingCase) => {
      shell.appStorefront = enterBuyingCase(buyingCase);
      for (const [outcome, cause] of [
        [{ endReason: "credits" }, "Call ended: out of credits."],
        [{ refusal: "credits" }, "Calls need credits."],
      ] as const) {
        useVoiceSessionStore.setState(
          useVoiceSessionStore.getInitialState(),
          true,
        );
        useVoiceSessionStore.setState(outcome);
        const { container, unmount } = render(<VoiceOutcomeLine />);

        expect(outcomeLine()).toBe(
          buyingCase.offer === "words"
            ? `${cause} You can add credit on our website.`
            : cause,
        );
        expect(
          screen.queryByRole("button", { name: "Get credits" }) === null,
        ).toBe(buyingCase.offer !== "link");
        if (buyingCase.offer === "nothing") {
          expect(container.textContent).not.toMatch(SAYS_OF_BUYING);
        }
        unmount();
      }
    },
  );
});
