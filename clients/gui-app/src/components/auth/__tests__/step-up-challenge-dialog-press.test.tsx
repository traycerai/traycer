import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  reenterAndSettle,
  switchAndSettle,
} from "@/hooks/auth/__tests__/settled-sign-in";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bound.binding,
}));

import { StepUpChallengeDialog } from "@/components/auth/step-up-challenge-dialog";

const SEND_FAILED = "Couldn't send a verification code. Try again.";
const VERIFY_FAILED = "Couldn't verify that code. Try again.";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

function renderDialog(): void {
  if (queryClient === null) throw new Error("no query client");
  render(
    <QueryClientProvider client={queryClient}>
      <StepUpChallengeDialog
        request={{
          id: 1,
          purpose: "session-revoke",
          resolve: () => undefined,
          reject: () => undefined,
        }}
        hasSavedEmail
        onVerified={() => undefined}
        onCancel={() => undefined}
        onSignInAgain={() => undefined}
      />
    </QueryClientProvider>,
  );
}

async function releaseUntilSettled(): Promise<void> {
  onlineManager.setOnline(true);
  await waitFor(() =>
    expect(queryClient?.getMutationCache().getAll()[0]?.state.status).toBe(
      "error",
    ),
  );
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  queryClient?.clear();
  queryClient = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("StepUpChallengeDialog writes held before they are sent", () => {
  it("says the code was not sent, and sends none, once the same account signed in again", async () => {
    const request = vi.spyOn(realSignIn().auth, "requestStepUpChallenge");
    onlineManager.setOnline(false);
    renderDialog();
    await waitFor(() =>
      expect(
        queryClient?.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );

    await reenterAndSettle(realSignIn());
    await releaseUntilSettled();

    expect(await screen.findByText(SEND_FAILED)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("sends no code, and says nothing, once another account signed in", async () => {
    const request = vi.spyOn(realSignIn().auth, "requestStepUpChallenge");
    onlineManager.setOnline(false);
    renderDialog();
    await waitFor(() =>
      expect(
        queryClient?.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );

    await switchAndSettle(realSignIn());
    await releaseUntilSettled();

    expect(request).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(SEND_FAILED)).toBeNull();
  });

  it("verifies nothing, and says nothing, once another account signed in", async () => {
    vi.spyOn(realSignIn().auth, "requestStepUpChallenge").mockResolvedValue({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    });
    const verify = vi.spyOn(realSignIn().auth, "verifyStepUpChallenge");
    renderDialog();
    await screen.findByText("Check your email for the verification code.");
    fireEvent.change(screen.getByLabelText("Email code"), {
      target: { value: "123456" },
    });
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() =>
      expect(
        queryClient
          ?.getMutationCache()
          .getAll()
          .some((mutation) => mutation.state.isPaused),
      ).toBe(true),
    );

    await switchAndSettle(realSignIn());
    onlineManager.setOnline(true);
    await waitFor(() =>
      expect(
        queryClient
          ?.getMutationCache()
          .getAll()
          .filter((mutation) => mutation.state.status === "error"),
      ).toHaveLength(1),
    );

    expect(verify).not.toHaveBeenCalled();
    expect(screen.queryByText(VERIFY_FAILED)).toBeNull();
  });
});
