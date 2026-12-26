import { Fragment, StrictMode, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
  readonly hasSavedEmail: boolean;
  readonly purpose: StepUpPromptPurpose;
  readonly onSignInAgain: () => void;
}

function renderDialog(
  Wrapper: (props: { readonly children: ReactNode }) => ReactNode,
  overrides: Partial<DialogOptions>,
) {
  const options: DialogOptions = {
    onVerified: () => undefined,
    hasSavedEmail: true,
    purpose: "session-revoke",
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
          hasSavedEmail={options.hasSavedEmail}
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

    expect(
      await screen.findByText("Check your email for the verification code."),
    ).toBeTruthy();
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

  it("says a failed send inline and sends again from Resend code", async () => {
    auth.requestStepUpChallenge.mockResolvedValueOnce({
      kind: "network-error",
    });
    renderDialog(Wrapper, {});

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't send a verification code. Try again.",
    );
    expect(screen.queryByText("Sending code")).toBeNull();
    expect(screen.getByText("Couldn't send a code.")).toBeTruthy();
    expect(
      screen.queryByText("Check your email for the verification code."),
    ).toBeNull();
    expect(screen.queryByText(/Enter the code sent to your email/)).toBeNull();
    const resend = screen.getByRole("button", { name: "Resend code" });
    expect(resend.hasAttribute("disabled")).toBe(false);

    fireEvent.click(resend);

    expect(
      await screen.findByText("Check your email for the verification code."),
    ).toBeTruthy();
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

    expect(await screen.findByText("Sending code")).toBeTruthy();
    expect(screen.queryByText(/Enter the code sent to your email/)).toBeNull();
    // One live region spans sending and sent, so the change is announced.
    const status = screen.getByRole("status");
    expect(status.textContent).not.toContain("Check your email");

    challenge.resolve(SENT);

    expect(
      await screen.findByText(
        "Enter the code sent to your email to continue signing out sessions.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Sending code")).toBeNull();
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe(
      "Check your email for the verification code.",
    );
  });

  it("words a sent code for signing out every session", async () => {
    renderDialog(Fragment, { purpose: "global-revoke" });

    expect(
      await screen.findByText(
        "Enter the code sent to your email before signing out every session.",
      ),
    ).toBeTruthy();
  });
});

describe("<StepUpChallengeDialog /> with no saved address", () => {
  it.each<{
    readonly purpose: StepUpPromptPurpose;
    readonly title: string;
  }>([
    {
      purpose: "session-revoke",
      title: "Verify session sign-out",
    },
    {
      purpose: "global-revoke",
      title: "Verify sign out everywhere",
    },
  ])(
    "asks to sign in again for $title, with no code request",
    ({ purpose, title }) => {
      const onSignInAgain = vi.fn();
      renderDialog(Fragment, { hasSavedEmail: false, purpose, onSignInAgain });

      expect(screen.getByText(title)).toBeTruthy();
      expect(
        screen.getByRole("dialog").getAttribute("aria-describedby"),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

      expect(onSignInAgain).toHaveBeenCalledTimes(1);
      expect(auth.requestStepUpChallenge).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Email code")).toBeNull();
    },
  );
});
