import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AddProfileWaitingStep } from "@/components/settings/panels/add-provider-profile-dialog";
import type { ProviderProfileLoginFlowCodePaste } from "@/components/settings/panels/use-provider-profile-login-flow";

const DISABLED_CODE_PASTE: ProviderProfileLoginFlowCodePaste = {
  providerId: "claude-code",
  enabled: false,
  attemptId: 0,
  restartNotice: null,
  phase: "idle",
  submitError: null,
  submit: () => {},
  touch: () => {},
};

const ANTIGRAVITY_PASTES = [
  ["a plain Google code", "4/0AbCdEf-gh_IjKl"],
  [
    "the full callback URL",
    "https://antigravity.google/oauth-callback?state=s1&code=4/0AbCd-ef&scope=email%20profile",
  ],
] as const;

function renderPasteStep(
  providerId: ProviderProfileLoginFlowCodePaste["providerId"],
) {
  const submit = vi.fn<(code: string) => void>();
  render(
    <AddProfileWaitingStep
      loginUrl="https://accounts.google.com/o/oauth2/auth?state=s1"
      userCode={null}
      loginCapability={{
        oauthArgs: [],
        token: null,
        codePaste: {},
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: {},
      }}
      isLocalHost={false}
      queuePending={false}
      startingCopy={null}
      cancelRequested={false}
      cancelPending={false}
      cancelDisabled={false}
      waiting
      codePaste={{ ...DISABLED_CODE_PASTE, providerId, enabled: true, submit }}
      onOpenExternalLink={() => {}}
      onCancel={() => {}}
    />,
  );
  return submit;
}

describe("<AddProfileWaitingStep /> paste field", () => {
  it.each(ANTIGRAVITY_PASTES)(
    "submits %s unchanged for Antigravity",
    (_name, value) => {
      const submit = renderPasteStep("antigravity");
      fireEvent.paste(screen.getByRole("textbox"), {
        clipboardData: { getData: () => value },
      });
      expect(submit.mock.calls).toEqual([[value]]);
      cleanup();
    },
  );

  it("enables Submit for a typed Antigravity code and preserves it", () => {
    const submit = renderPasteStep("antigravity");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: " 4/0AbCdEf " },
    });
    const button = screen.getByRole("button", { name: "Submit code" });
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(submit.mock.calls).toEqual([[" 4/0AbCdEf "]]);
    cleanup();
  });

  it("still holds a Claude code without # and submits one with it", () => {
    const submit = renderPasteStep("claude-code");
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "4/0AbCdEf" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "Submit code" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.change(input, { target: { value: "abc123#xyz789" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(submit.mock.calls).toEqual([["abc123#xyz789"]]);
    cleanup();
  });
});

describe("<AddProfileWaitingStep />", () => {
  it("opens and copies the external sign-in URL with the requested action variants", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = vi.fn((_value: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const onOpenExternalLink = vi.fn();
    const onCancel = vi.fn();

    try {
      render(
        <AddProfileWaitingStep
          loginUrl="https://auth.openai.com/oauth/authorize?state=test"
          userCode={null}
          // Deliberately `{}` on a REMOTE host: the remote branch returns
          // before the marker is read, so this row also pins that a child
          // which opens its own browser is irrelevant when that browser is on
          // a machine the user cannot see.
          loginCapability={{
            oauthArgs: ["login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: {},
          }}
          isLocalHost={false}
          queuePending={false}
          startingCopy={null}
          cancelRequested={false}
          cancelPending={false}
          cancelDisabled={false}
          waiting
          codePaste={DISABLED_CODE_PASTE}
          onOpenExternalLink={onOpenExternalLink}
          onCancel={onCancel}
        />,
      );

      const openButton = screen.getByRole("button", {
        name: "Open browser again",
      });
      const copyButton = screen.getByRole("button", {
        name: "Copy sign-in link",
      });
      const cancelButton = screen.getByRole("button", {
        name: "Cancel sign-in",
      });

      expect(openButton.getAttribute("data-variant")).toBe("outline");
      expect(copyButton.getAttribute("data-variant")).toBe("outline");
      expect(cancelButton.getAttribute("data-variant")).toBe("destructive");
      expect(cancelButton.textContent).toBe("Cancel");

      expect(onOpenExternalLink).toHaveBeenCalledTimes(1);
      expect(onOpenExternalLink).toHaveBeenCalledWith(
        "https://auth.openai.com/oauth/authorize?state=test",
      );
      fireEvent.click(openButton);
      expect(onOpenExternalLink).toHaveBeenCalledTimes(2);

      await act(async () => {
        fireEvent.click(copyButton);
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(
        "https://auth.openai.com/oauth/authorize?state=test",
      );
      expect(
        screen.getByRole("button", { name: "Copied sign-in link" }),
      ).toBeDefined();

      fireEvent.click(cancelButton);
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      if (clipboardDescriptor === undefined) {
        Reflect.deleteProperty(navigator, "clipboard");
      } else {
        Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      }
    }
  });

  // Retitled: the absence of a device code used to BE the reason this did not
  // auto-open, and that was the proxy that gave Kimi two consent tabs. The
  // reason is now stated directly - Claude's CLI opens the browser itself - and
  // `userCode` stays null only because Claude has no device code to show.
  it("does not auto-open on a local host when the child opens its own browser", () => {
    const onOpenExternalLink = vi.fn();
    render(
      <AddProfileWaitingStep
        loginUrl="https://claude.com/cai/oauth/authorize?code=true"
        userCode={null}
        loginCapability={{
          oauthArgs: ["setup-token"],
          token: null,
          codePaste: null,
          terminalLogin: null,
          remoteSafe: null,
          selfOpensBrowser: {},
        }}
        isLocalHost
        queuePending={false}
        startingCopy={null}
        cancelRequested={false}
        cancelPending={false}
        cancelDisabled={false}
        waiting
        codePaste={DISABLED_CODE_PASTE}
        onOpenExternalLink={onOpenExternalLink}
        onCancel={() => {}}
      />,
    );
    expect(onOpenExternalLink).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open browser" })).toBeDefined();
    cleanup();
  });

  it("shows the device code, hides the paste field, and auto-opens on a local host", () => {
    const enabledPaste: ProviderProfileLoginFlowCodePaste = {
      ...DISABLED_CODE_PASTE,
      enabled: true,
    };
    const onOpenExternalLink = vi.fn();
    render(
      <AddProfileWaitingStep
        loginUrl="https://auth.openai.com/codex/device"
        userCode="7CH1-OXNVU"
        // Codex prints a URL and a code for the GUI to open, so the marker is
        // null and the tab is ours to open. The device code is what gets
        // DISPLAYED here; it is no longer what decides the opening.
        loginCapability={{
          oauthArgs: ["login", "--device-auth"],
          token: null,
          codePaste: null,
          terminalLogin: null,
          remoteSafe: {},
          selfOpensBrowser: null,
        }}
        isLocalHost
        queuePending={false}
        startingCopy={null}
        cancelRequested={false}
        cancelPending={false}
        cancelDisabled={false}
        waiting
        codePaste={enabledPaste}
        onOpenExternalLink={onOpenExternalLink}
        onCancel={() => {}}
      />,
    );
    expect(onOpenExternalLink).toHaveBeenCalledTimes(1);
    expect(screen.getByText("7CH1-OXNVU")).toBeDefined();
    expect(screen.queryByLabelText("Paste the code")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open browser again" }),
    ).toBeDefined();
    cleanup();
  });

  it("shows the tick only on the copy button that was clicked", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = vi.fn((_value: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      render(
        <AddProfileWaitingStep
          loginUrl="https://auth.openai.com/codex/device"
          userCode="7CH1-OXNVU"
          loginCapability={{
            oauthArgs: ["login", "--device-auth"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          }}
          isLocalHost={false}
          queuePending={false}
          startingCopy={null}
          cancelRequested={false}
          cancelPending={false}
          cancelDisabled={false}
          waiting
          codePaste={DISABLED_CODE_PASTE}
          onOpenExternalLink={() => {}}
          onCancel={() => {}}
        />,
      );

      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Copy sign-in code" }),
        );
        await Promise.resolve();
      });

      expect(
        screen.getByRole("button", { name: "Copied sign-in code" }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", { name: "Copy sign-in link" }),
      ).toBeDefined();
      expect(writeText).toHaveBeenCalledWith("7CH1-OXNVU");

      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Copy sign-in link" }),
        );
        await Promise.resolve();
      });

      expect(
        screen.getByRole("button", { name: "Copied sign-in link" }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", { name: "Copied sign-in code" }),
      ).toBeDefined();
      expect(writeText).toHaveBeenCalledWith(
        "https://auth.openai.com/codex/device",
      );
    } finally {
      cleanup();
      if (clipboardDescriptor === undefined) {
        Reflect.deleteProperty(navigator, "clipboard");
      } else {
        Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      }
    }
  });

  it("does not auto-open a localhost-redirect Google link for personal Antigravity, but copies, reopens and takes a pasted code", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = vi.fn((_value: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    // The CLI already opened this link in the default browser; its redirect is
    // the CLI's own loopback callback, which a second tab would race.
    const loginUrl =
      "https://accounts.google.com/o/oauth2/auth?access_type=offline" +
      "&client_id=123456789012-syntheticclientid.apps.googleusercontent.com" +
      "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" +
      "&code_challenge_method=S256" +
      "&redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fauth%2Fcallback" +
      "&response_type=code&scope=openid%20email%20profile" +
      "&state=synthetic-state-0123456789";
    const onOpenExternalLink = vi.fn();
    const submit = vi.fn<(code: string) => void>();

    try {
      render(
        <AddProfileWaitingStep
          loginUrl={loginUrl}
          userCode={null}
          loginCapability={{
            oauthArgs: [],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          }}
          isLocalHost
          queuePending={false}
          startingCopy={null}
          cancelRequested={false}
          cancelPending={false}
          cancelDisabled={false}
          waiting
          codePaste={{
            ...DISABLED_CODE_PASTE,
            providerId: "antigravity",
            enabled: true,
            submit,
          }}
          onOpenExternalLink={onOpenExternalLink}
          onCancel={() => {}}
        />,
      );

      expect(onOpenExternalLink).not.toHaveBeenCalled();
      expect(screen.getByText(/sign-in finishes automatically/i)).toBeDefined();

      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Copy sign-in link" }),
        );
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(loginUrl);

      fireEvent.click(screen.getByRole("button", { name: "Open browser" }));
      expect(onOpenExternalLink.mock.calls).toEqual([[loginUrl]]);

      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "4/0AbCdEf-gh_IjKl" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Submit code" }));
      expect(submit.mock.calls).toEqual([["4/0AbCdEf-gh_IjKl"]]);
    } finally {
      cleanup();
      if (clipboardDescriptor === undefined) {
        Reflect.deleteProperty(navigator, "clipboard");
      } else {
        Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      }
    }
  });
});
