import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HeaderIdentity } from "@/components/layout/header/header-actions";
import { AuthService } from "@/lib/auth/auth-service";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";

const authHarness = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<boolean>>(),
  prepareSignOut: vi.fn<() => () => Promise<boolean>>(),
}));

vi.mock("@/components/auth/user-menu", () => ({
  UserMenu: () => <span data-testid="user-menu" />,
}));
vi.mock("@/components/layout/header/sign-in-button", () => ({
  SignInButton: () => <span data-testid="sign-in" />,
}));

function signedInAs(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  });
}

function signedOut(): void {
  act(() => {
    useAuthStore.setState({ status: "signed-out", profile: null });
  });
}

/** The gate's header, the dialog's real seat where no shell is up. */
function mountSeat(): void {
  mountSeatWithQueryClient(new QueryClient());
}

function HostRuntimeAuthContext(props: {
  readonly auth: AuthService | null;
  readonly onCapture: (auth: AuthService) => void;
  readonly children: ReactNode;
}) {
  const binding = useHostBinding();
  if (binding === null) throw new Error("expected the host runtime binding");
  const { onCapture } = props;
  useEffect(() => {
    onCapture(binding.auth);
  }, [binding.auth, onCapture]);
  const contextValue =
    props.auth === null ? binding : { ...binding, auth: props.auth };
  return (
    <HostRuntimeContext.Provider value={contextValue}>
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

function mountSeatWithQueryClient(queryClient: QueryClient): void {
  const captured: { auth: AuthService | null } = { auth: null };
  const renderSeat = (replacement: AuthService | null) => (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>
        <HostRuntimeAuthContext
          auth={replacement}
          onCapture={(current) => (captured.auth = current)}
        >
          <HeaderIdentity showAppSettings={false} hostsSignOutConfirm />
        </HostRuntimeAuthContext>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
  render(renderSeat(null));
  const auth = captured.auth;
  if (auth === null) throw new Error("expected the host runtime auth service");
  vi.spyOn(auth, "prepareSignOut").mockImplementation(() =>
    authHarness.prepareSignOut(),
  );
}

function askToSignOut(): void {
  act(() => {
    useSignOutConfirmStore.getState().setOpen(true);
  });
}

function deferred<T>() {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise has not been initialized");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function heldSignOut() {
  const result = deferred<boolean>();
  // The store queues subsequent sessions behind this operation even if
  // an assertion fails before the test releases it.
  onTestFinished(() => result.resolve(false));
  return result;
}

function expectSignOutLocked(action: HTMLElement): void {
  expect(action.hasAttribute("disabled")).toBe(false);
  expect(action.getAttribute("aria-disabled")).toBe("true");
}

function expectSignOutAvailable(action: HTMLElement): void {
  expect(action.hasAttribute("disabled")).toBe(false);
  expect(action.hasAttribute("aria-disabled")).toBe(false);
}

describe("the pending sign-out question", () => {
  beforeEach(() => {
    signedOut();
    useSignOutConfirmStore.setState({ open: false });
    authHarness.signOut.mockReset();
    authHarness.signOut.mockResolvedValue(true);
    authHarness.prepareSignOut.mockReset();
    authHarness.prepareSignOut.mockImplementation(
      () => () => authHarness.signOut(),
    );
  });

  afterEach(() => {
    cleanup();
    signedOut();
    useSignOutConfirmStore.setState({ open: false });
    vi.useRealTimers();
  });

  it("does not come back for the next account after the session ends elsewhere", () => {
    signedInAs("user-a");
    mountSeat();
    askToSignOut();
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();

    signedOut();
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();

    signedInAs("user-b");
    expect(screen.getByTestId("user-menu")).not.toBeNull();
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });

  it("survives an update to the same session, and the seat changing hands", () => {
    signedInAs("user-a");
    mountSeat();
    askToSignOut();

    signedInAs("user-a");
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();

    cleanup();
    mountSeat();
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
  });

  it("keeps the failed sign-out visible, locks while retrying, and closes after success", async () => {
    signedInAs("test-session");
    const retry = heldSignOut();
    const retryStarted = deferred<void>();
    authHarness.signOut
      .mockImplementationOnce(() => Promise.resolve(false))
      .mockImplementationOnce(() => {
        retryStarted.resolve(undefined);
        return retry.promise;
      });
    mountSeat();
    askToSignOut();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't sign out. Please try again.");
    expect(
      screen.getByText(
        "You'll need to sign in again to use Traycer in this app.",
      ),
    ).not.toBeNull();
    const retryButton = screen.getByRole("button", { name: "Sign out" });
    expectSignOutAvailable(retryButton);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(screen.getByTestId("user-menu")).not.toBeNull();

    retryButton.focus();
    fireEvent.click(retryButton);
    await retryStarted.promise;
    expectSignOutLocked(retryButton);
    expect(document.activeElement).toBe(retryButton);
    fireEvent.click(retryButton);
    expect(authHarness.signOut).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useAuthStore.getState().status).toBe("signed-in");

    await act(async () => {
      retry.resolve(true);
      await retry.promise;
    });
    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );
    expect(authHarness.signOut).toHaveBeenCalledTimes(2);
  });

  it("keeps pending and failed sign-out state across header-seat remounts", async () => {
    signedInAs("test-session");
    const pendingSignOut = heldSignOut();
    const signOutStarted = deferred<void>();
    const queryClient = new QueryClient();
    authHarness.signOut.mockImplementationOnce(() => {
      signOutStarted.resolve(undefined);
      return pendingSignOut.promise;
    });
    mountSeatWithQueryClient(queryClient);
    askToSignOut();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await signOutStarted.promise;
    expect(authHarness.signOut).toHaveBeenCalledTimes(1);

    cleanup();
    mountSeatWithQueryClient(queryClient);
    const remountedAction = screen.getByRole("button", { name: "Sign out" });
    expectSignOutLocked(remountedAction);

    await act(async () => {
      pendingSignOut.resolve(false);
      await pendingSignOut.promise;
    });

    expect
      .soft(screen.queryByRole("alert")?.textContent)
      .toBe("Couldn't sign out. Please try again.");
    expectSignOutAvailable(remountedAction);
    expect(useAuthStore.getState().status).toBe("signed-in");

    cleanup();
    mountSeatWithQueryClient(queryClient);
    expect
      .soft(screen.queryByRole("alert")?.textContent)
      .toBe("Couldn't sign out. Please try again.");
    expectSignOutAvailable(screen.getByRole("button", { name: "Sign out" }));
  });

  it("retries the prepared sign-out for family A after the same user returns in family B", async () => {
    const userId = "returning-user";
    let activeFamily = "family-a";
    const attemptedFamilies: string[] = [];
    authHarness.prepareSignOut.mockImplementation(() => {
      const capturedFamily = activeFamily;
      return () => {
        attemptedFamilies.push(capturedFamily);
        return authHarness.signOut();
      };
    });
    authHarness.signOut
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    signedInAs(userId);
    mountSeatWithQueryClient(new QueryClient());
    askToSignOut();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(attemptedFamilies).toEqual(["family-a"]);
    expect(authHarness.prepareSignOut).toHaveBeenCalledOnce();

    // The renderer adopts B, but the failed dialog retains its prepared A callback.
    activeFamily = "family-b";
    signedInAs(userId);
    expect(screen.getByRole("alert")).toBeDefined();
    expect(useAuthStore.getState().status).toBe("signed-in");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );

    expect(attemptedFamilies).toEqual(["family-a", "family-a"]);
    expect(attemptedFamilies).not.toContain("family-b");
    expect(authHarness.prepareSignOut).toHaveBeenCalledOnce();
    expect(authHarness.signOut).toHaveBeenCalledTimes(2);
  });

  it("queues a new sign-out behind old cleanup without leaking its failure", async () => {
    signedInAs(crypto.randomUUID());
    const queryClient = new QueryClient();
    const oldCleanup = heldSignOut();
    const newCleanup = heldSignOut();
    const oldSignOutStarted = deferred<void>();
    const newSignOutStarted = deferred<void>();
    authHarness.signOut
      .mockImplementationOnce(() => {
        oldSignOutStarted.resolve(undefined);
        return oldCleanup.promise;
      })
      .mockImplementationOnce(() => {
        newSignOutStarted.resolve(undefined);
        return newCleanup.promise;
      });
    mountSeatWithQueryClient(queryClient);
    askToSignOut();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await oldSignOutStarted.promise;
    expect(authHarness.signOut).toHaveBeenCalledTimes(1);

    signedOut();
    signedInAs(crypto.randomUUID());
    askToSignOut();
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(authHarness.signOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
    const queuedAction = screen.getByRole("button", { name: "Sign out" });
    expectSignOutLocked(queuedAction);
    fireEvent.click(queuedAction);
    expect(authHarness.prepareSignOut).toHaveBeenCalledTimes(2);

    await act(async () => {
      oldCleanup.resolve(false);
      await oldCleanup.promise;
      await vi.advanceTimersByTimeAsync(0);
    });
    await newSignOutStarted.promise;
    expect(authHarness.signOut).toHaveBeenCalledTimes(2);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();
    expectSignOutLocked(screen.getByRole("button", { name: "Sign out" }));

    await act(async () => {
      newCleanup.resolve(true);
      await newCleanup.promise;
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(authHarness.signOut).toHaveBeenCalledTimes(2);
  });
});
