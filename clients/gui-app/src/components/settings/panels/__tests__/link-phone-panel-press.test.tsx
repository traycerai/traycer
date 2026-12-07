import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import {
  claimedStatusWithCode,
  queryResultWithCode,
  statusResult,
} from "./link-phone-panel-test-support";

const mocks = vi.hoisted(() => ({
  useAuthLinkLoginCode: vi.fn(),
  useAuthLinkLoginStatus: vi.fn(),
  binding: null as RealSignInBinding["binding"] | null,
}));

vi.mock("@/hooks/auth/use-link-login-code-query", () => ({
  LINK_LOGIN_REMINT_MS: 50_000,
  useAuthLinkLoginCode: mocks.useAuthLinkLoginCode,
  useEvictLinkLoginCode: () => vi.fn(),
}));
vi.mock("@/hooks/auth/use-link-login-status-query", () => ({
  useAuthLinkLoginStatus: mocks.useAuthLinkLoginStatus,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://platform.test/sign-in" }),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
  useAuthService: () => {
    if (mocks.binding === null) throw new Error("no binding");
    return mocks.binding.auth;
  },
}));

import { LinkPhonePanel } from "../link-phone-panel";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

async function pressApproveHeld(): Promise<void> {
  if (queryClient === null) throw new Error("no query client");
  const client = queryClient;
  render(
    <QueryClientProvider client={client}>
      <LinkPhonePanel />
    </QueryClientProvider>,
  );
  onlineManager.setOnline(false);
  act(() => screen.getByTestId("link-phone-approve").click());
  await waitFor(() =>
    expect(client.getMutationCache().getAll()[0]?.state.isPaused).toBe(true),
  );
}

async function release(): Promise<void> {
  onlineManager.setOnline(true);
  await waitFor(() =>
    expect(queryClient?.getMutationCache().getAll()[0]?.state.status).toBe(
      "error",
    ),
  );
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  mocks.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mocks.useAuthLinkLoginCode.mockReturnValue(queryResultWithCode(Date.now()));
  mocks.useAuthLinkLoginStatus.mockReturnValue(
    statusResult(claimedStatusWithCode(Date.now(), "Mozilla/5.0", "47")),
  );
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  signIn?.dispose();
  signIn = null;
  mocks.binding = null;
  queryClient?.clear();
  queryClient = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LinkPhonePanel approve held before it is sent", () => {
  it("sends nothing and shows no failure line once another account signed in", async () => {
    const respond = vi.spyOn(realSignIn().auth, "respondLinkLogin");
    await pressApproveHeld();

    await switchAndSettle(realSignIn());
    await release();

    expect(respond).not.toHaveBeenCalled();
    expect(screen.queryByTestId("link-phone-respond-failed")).toBeNull();
  });

  it("sends nothing and shows the panel's failure line once the same account signed in again", async () => {
    const respond = vi.spyOn(realSignIn().auth, "respondLinkLogin");
    await pressApproveHeld();

    await reenterAndSettle(realSignIn());
    await release();

    expect(respond).not.toHaveBeenCalled();
    expect(await screen.findByTestId("link-phone-respond-failed")).toBeTruthy();
  });
});
