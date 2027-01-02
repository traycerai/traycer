import { Fragment, StrictMode, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RetainedStepUpVerifyFetchResult,
  StepUpChallengeFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { StepUpCredential } from "@/lib/auth/step-up-flow";
import type {
  StepUpPromptPurpose,
  StepUpPromptRequest,
} from "@/lib/auth/step-up-prompt";

// The REAL mutation stack: `useMutation`'s observers and the dialog on top of
// them. Only the auth transport under `useHostBinding()` is faked, because the
// defect is TanStack detaching an observer from a mutation fired in the mount
// pass - which no fake of the mutation hooks themselves can show.
const auth = vi.hoisted(() => ({
  requestStepUpChallenge: vi.fn<() => Promise<StepUpChallengeFetchResult>>(),
  verifyStepUpChallenge:
    vi.fn<(code: string) => Promise<RetainedStepUpVerifyFetchResult>>(),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const binding = { auth };
  return { ...actual, useHostBinding: () => binding };
});

import { StepUpChallengeDialog } from "@/components/auth/step-up-challenge-dialog";

const SENT: StepUpChallengeFetchResult = {
  kind: "ok",
  response: { ok: true, expires_in: 600 },
};

function prompt(purpose: StepUpPromptPurpose): StepUpPromptRequest {
  return {
    id: 1,
    purpose,
    resolve: () => undefined,
    reject: () => undefined,
  };
}

/** The desktop renderer mounts under `<StrictMode>`, so the dev builds run
 *  every mount effect setup -> cleanup -> setup. Production runs it once;
 *  the dialog has to work in both. */
const MOUNT_MODES = [
  { name: "under StrictMode", Wrapper: StrictMode },
  { name: "without StrictMode", Wrapper: Fragment },
] as const;

interface DialogOptions {
  readonly onVerified: (credential: StepUpCredential) => void;
  readonly savedEmail: string | null;
  readonly purpose: StepUpPromptPurpose;
  readonly onSignInAgain: () => void;
}

function renderDialog(
  Wrapper: (props: { readonly children: ReactNode }) => ReactNode,
  overrides: Partial<DialogOptions>,
) {
  const options: DialogOptions = {
    onVerified: () => undefined,
    savedEmail: "person@example.com",
    purpose: { kind: "session-revoke" },
    onSignInAgain: () => undefined,
    ...overrides,
  };
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(
    <Wrapper>
      <QueryClientProvider client={queryClient}>
        <StepUpChallengeDialog
          request={prompt(options.purpose)}
          savedEmail={options.savedEmail}
          mayStopSandboxes={false}
          onVerified={options.onVerified}
          onCancel={() => undefined}
          onSignInAgain={options.onSignInAgain}
        />
      </QueryClientProvider>
    </Wrapper>,
  );
}

function codeField(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Email code");
}

const PRESSES = ["Enter", "Verify"] as const;

/** Enter in the code field, or a click on Verify. */
async function press(
  user: UserEvent,
  control: (typeof PRESSES)[number],
): Promise<void> {
  if (control === "Enter") {
    codeField().focus();
    await user.keyboard("{Enter}");
    return;
  }
  await user.click(screen.getByRole("button", { name: "Verify" }));
}

/**
 * Both presses before React renders again, as queued input can arrive. jsdom
 * has no implicit submission, so Enter is the form's submit.
 */
function pressTwiceAtOnce(control: (typeof PRESSES)[number]): void {
  const verify = screen.getByRole<HTMLButtonElement>("button", {
    name: "Verify",
  });
  const form = codeField().form;
  if (form === null) throw new Error("no code form");
  act(() => {
    for (let count = 0; count < 2; count += 1) {
      if (control === "Enter") fireEvent.submit(form);
      else fireEvent.click(verify);
    }
  });
}

/** The shell takes a code once: any later check of it is refused. */
function takesTheCodeOnce() {
  const first = Promise.withResolvers<RetainedStepUpVerifyFetchResult>();
  auth.verifyStepUpChallenge
    .mockResolvedValue({ kind: "invalid" })
    .mockReturnValueOnce(first.promise);
  return () => first.resolve({ kind: "ok", response: { expires_in: 300 } });
}

beforeEach(() => {
  auth.requestStepUpChallenge.mockResolvedValue(SENT);
  auth.verifyStepUpChallenge.mockResolvedValue({
    kind: "ok",
    response: { expires_in: 300 },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each(MOUNT_MODES)("<StepUpChallengeDialog /> $name", ({ Wrapper }) => {
  it("sends one code on open, then leaves 'Sending code' for the code field", async () => {
    renderDialog(Wrapper, {});

    await screen.findByText("Check your email for the verification code.");
    expect(screen.queryByText("Sending code")).toBeNull();
    expect(codeField().disabled).toBe(false);
    expect(
      screen
        .getByRole("button", { name: "Resend code" })
        .hasAttribute("disabled"),
    ).toBe(false);
    // One email per prompt, whatever the mount pass does.
    expect(auth.requestStepUpChallenge).toHaveBeenCalledTimes(1);
  });

  it("hands the verified credential back once the code is accepted", async () => {
    const onVerified = vi.fn<(credential: StepUpCredential) => void>();
    renderDialog(Wrapper, { onVerified });
    await screen.findByText("Check your email for the verification code.");

    fireEvent.change(codeField(), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
    expect(auth.verifyStepUpChallenge).toHaveBeenCalledWith("123456");
    // 300 s from the verify response, less the client's small expiry skew.
    const credential = onVerified.mock.calls.at(0)?.[0];
    expect(credential?.expiresAtMs).toBeGreaterThan(Date.now());
  });

  it.each(PRESSES)(
    "checks the code once when %s is pressed twice at once",
    async (control) => {
      const accept = takesTheCodeOnce();
      const onVerified = vi.fn<(credential: StepUpCredential) => void>();
      renderDialog(Wrapper, { onVerified });
      await screen.findByText("Check your email for the verification code.");
      fireEvent.change(codeField(), { target: { value: "123456" } });

      pressTwiceAtOnce(control);
      accept();

      await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(auth.verifyStepUpChallenge).toHaveBeenCalledTimes(1);
    },
  );

  it.each(PRESSES)(
    "checks nothing when %s is pressed again on an accepted code",
    async (control) => {
      const accept = takesTheCodeOnce();
      const onVerified = vi.fn<(credential: StepUpCredential) => void>();
      const user = userEvent.setup({ delay: null });
      renderDialog(Wrapper, { onVerified });
      await screen.findByText("Check your email for the verification code.");
      fireEvent.change(codeField(), { target: { value: "123456" } });
      await press(user, control);
      accept();
      await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));

      await press(user, control);

      expect(screen.queryByRole("alert")).toBeNull();
      expect(onVerified).toHaveBeenCalledTimes(1);
      expect(auth.verifyStepUpChallenge).toHaveBeenCalledTimes(1);
    },
  );

  it("takes another code after a wrong one", async () => {
    auth.verifyStepUpChallenge.mockResolvedValueOnce({ kind: "invalid" });
    const onVerified = vi.fn<(credential: StepUpCredential) => void>();
    renderDialog(Wrapper, { onVerified });
    await screen.findByText("Check your email for the verification code.");
    fireEvent.change(codeField(), { target: { value: "111111" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(codeField().disabled).toBe(false));

    fireEvent.change(codeField(), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
    expect(auth.verifyStepUpChallenge).toHaveBeenLastCalledWith("123456");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a failed send inline and sends again from Resend code", async () => {
    auth.requestStepUpChallenge.mockResolvedValueOnce({
      kind: "network-error",
    });
    renderDialog(Wrapper, {});

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't send a verification code. Try again.",
    );
    expect(screen.queryByText("Sending code")).toBeNull();
    screen.getByText("Couldn't send a code.");
    expect(
      screen.queryByText("Check your email for the verification code."),
    ).toBeNull();
    expect(screen.queryByText(/Enter the code sent to your email/)).toBeNull();
    const resend = screen.getByRole("button", { name: "Resend code" });
    expect(resend.hasAttribute("disabled")).toBe(false);

    fireEvent.click(resend);

    await screen.findByText("Check your email for the verification code.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(auth.requestStepUpChallenge).toHaveBeenCalledTimes(2);
    expect(codeField().disabled).toBe(false);
  });

  it("consumes a failed send that lands after the dialog unmounted", async () => {
    let fail: (error: Error) => void = () => undefined;
    auth.requestStepUpChallenge.mockImplementation(
      () =>
        new Promise<StepUpChallengeFetchResult>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { unmount } = renderDialog(Wrapper, {});
      await waitFor(() =>
        expect(auth.requestStepUpChallenge).toHaveBeenCalledTimes(1),
      );
      unmount();

      fail(new Error("offline"));
      // Node reports an unhandled rejection only once the microtasks that
      // produced it have drained, so give it two macrotask turns.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("<StepUpChallengeDialog /> code copy", () => {
  it("describes the code as sent only once the request has succeeded", async () => {
    const challenge = Promise.withResolvers<StepUpChallengeFetchResult>();
    auth.requestStepUpChallenge.mockReturnValue(challenge.promise);
    renderDialog(Fragment, {});

    await screen.findByText("Sending code");
    expect(screen.queryByText(/Enter the code sent to your email/)).toBeNull();
    // One live region spans sending and sent, so the change is announced.
    const status = screen.getByRole("status");
    expect(status.textContent).not.toContain("Check your email");

    challenge.resolve(SENT);

    await screen.findByText(
      "Enter the code sent to your email to continue signing out sessions.",
    );
    expect(screen.queryByText("Sending code")).toBeNull();
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe(
      "Check your email for the verification code.",
    );
  });

  it("words a sent code for signing out every session", async () => {
    renderDialog(Fragment, { purpose: { kind: "global-revoke" } });

    expect(
      await screen.findByText(
        "Enter the code sent to your email before signing out every session.",
      ),
    ).toBeTruthy();
  });
});

describe("<StepUpChallengeDialog /> for an email change", () => {
  it("names the saved address once the code is sent, and offers the website", async () => {
    const onSignInAgain = vi.fn();
    renderDialog(Fragment, {
      purpose: { kind: "email-change", email: "new@example.com" },
      onSignInAgain,
    });

    screen.getByRole("dialog", { name: "Confirm it's you" });
    await screen.findByText(
      "Enter the code we sent to person@example.com to change it.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Change it on the website" }),
    );

    expect(onSignInAgain).toHaveBeenCalledTimes(1);
  });

  it.each<StepUpPromptPurpose>([
    { kind: "session-revoke" },
    { kind: "global-revoke" },
  ])("offers no website change for $kind", async (purpose) => {
    renderDialog(Fragment, { purpose });

    await screen.findByText("Check your email for the verification code.");
    expect(
      screen.queryByRole("button", { name: "Change it on the website" }),
    ).toBeNull();
  });
});

describe("<StepUpChallengeDialog /> when the server counts too many requests", () => {
  const TOO_MANY = "Too many requests. Wait a moment and try again.";

  it("says so for the send of the code", async () => {
    auth.requestStepUpChallenge.mockResolvedValue({
      kind: "too-many-requests",
    });
    renderDialog(Fragment, {});

    expect((await screen.findByRole("alert")).textContent).toBe(TOO_MANY);
  });

  it("says so for the check of the code", async () => {
    auth.verifyStepUpChallenge.mockResolvedValue({
      kind: "too-many-requests",
    });
    renderDialog(Fragment, {});
    await screen.findByText("Check your email for the verification code.");

    fireEvent.change(codeField(), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    expect((await screen.findByRole("alert")).textContent).toBe(TOO_MANY);
  });
});

describe("<StepUpChallengeDialog /> with no saved address", () => {
  it.each<{
    readonly purpose: StepUpPromptPurpose;
    readonly title: string;
  }>([
    {
      purpose: { kind: "session-revoke" },
      title: "Verify session sign-out",
    },
    {
      purpose: { kind: "global-revoke" },
      title: "Verify sign out everywhere",
    },
  ])(
    "asks to sign in again for $title, with no code request",
    ({ purpose, title }) => {
      const onSignInAgain = vi.fn();
      renderDialog(Fragment, { savedEmail: null, purpose, onSignInAgain });

      screen.getByText(title);
      expect(
        screen.getByRole("dialog").getAttribute("aria-describedby"),
      ).toBeNull();
      screen.getByRole("button", { name: "Cancel" });
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

      expect(onSignInAgain).toHaveBeenCalledTimes(1);
      expect(auth.requestStepUpChallenge).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Email code")).toBeNull();
    },
  );
});
