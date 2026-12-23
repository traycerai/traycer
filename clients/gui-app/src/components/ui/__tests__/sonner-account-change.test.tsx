import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { AUTH_ERROR_SESSION_EXPIRED } from "@/lib/auth/auth-service";
import { AuthSessionExpiredToastBridge } from "@/providers/auth-session-expired-toast-bridge";

const authNotice = vi.hoisted(() => ({
  error: null as string | null,
  clear: vi.fn(),
}));
vi.mock("@/hooks/auth/use-auth-service-error", () => ({
  useAuthServiceError: () => authNotice.error,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ clearLastError: authNotice.clear }),
}));

function signedIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function activeIds(): Array<string | number> {
  return toast.getToasts().map((entry) => entry.id);
}

async function renderPendingToasts(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  toast.dismiss();
  authNotice.error = null;
  authNotice.clear.mockReset();
  signedIn("user-a");
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the app toaster across account changes", () => {
  it("dismisses an existing success and ordinary failure on account switch", async () => {
    vi.useFakeTimers();
    render(<Toaster />);
    let success: string | number = "";
    let failure: string | number = "";
    act(() => {
      success = toast.success("Saved");
      failure = toast.error("Couldn't save");
    });
    await renderPendingToasts();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByText("Couldn't save")).toBeTruthy();
    expect(activeIds()).toEqual(expect.arrayContaining([success, failure]));

    act(() => signedIn("user-b"));

    expect(activeIds()).not.toContain(success);
    expect(activeIds()).not.toContain(failure);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.queryByText("Couldn't save")).toBeNull();
  });

  it("keeps a toast raised immediately after the account change", async () => {
    vi.useFakeTimers();
    render(<Toaster />);
    const old = toast.error("Old account");
    let next: string | number = "";
    act(() => {
      signedIn("user-b");
      next = toast.success("New account");
    });
    await renderPendingToasts();
    expect(screen.getByText("New account")).toBeTruthy();
    expect(activeIds()).not.toContain(old);
    expect(activeIds()).toContain(next);
  });

  it("keeps a rendered notice when the next account reuses its id", async () => {
    vi.useFakeTimers();
    try {
      render(<Toaster />);
      act(() => {
        toast.error("Old account", { id: "shared-notice", duration: Infinity });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("Old account")).toBeTruthy();

      act(() => {
        signedIn("user-b");
        toast.error("New account", { id: "shared-notice", duration: Infinity });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(screen.queryByText("Old account")).toBeNull();
      expect(screen.getByText("New account")).toBeTruthy();
      expect(toast.getToasts()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "shared-notice",
            title: "New account",
          }),
        ]),
      );
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("keeps the session-expired toast raised by the sign-out", async () => {
    vi.useFakeTimers();
    render(
      <>
        <Toaster />
        <AuthSessionExpiredToastBridge />
      </>,
    );
    const old = toast.success("Old account");
    authNotice.error = AUTH_ERROR_SESSION_EXPIRED;
    act(() => useAuthStore.getState().setSignedOut());
    await renderPendingToasts();
    expect(screen.getByText("Session expired - sign in again.")).toBeTruthy();
    expect(activeIds()).not.toContain(old);
    expect(
      toast
        .getToasts()
        .some(
          (entry) =>
            "title" in entry &&
            entry.title === "Session expired - sign in again.",
        ),
    ).toBe(true);
    expect(authNotice.clear).toHaveBeenCalled();
  });

  it("keeps toasts when the same account rotates its token and republishes its profile", async () => {
    const signIn = await createRealSignInBinding();
    try {
      vi.useFakeTimers();
      render(<Toaster />);
      let success: string | number = "";
      let failure: string | number = "";
      act(() => {
        success = toast.success("Saved");
        failure = toast.error("Couldn't save");
      });
      await renderPendingToasts();
      expect(screen.getByText("Saved")).toBeTruthy();
      expect(screen.getByText("Couldn't save")).toBeTruthy();
      const profileFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        (input: string | URL, init: RequestInit | undefined) =>
          String(input).endsWith("/api/v3/auth/refresh")
            ? Promise.resolve(
                Response.json({
                  token: "rotated-a",
                  refreshToken: "rotated-a-refresh",
                }),
              )
            : profileFetch(input, init),
      );
      const adopted = Promise.withResolvers<void>();
      const subscription = signIn.auth.onSessionSnapshotChange((snapshot) => {
        if (snapshot.token === "rotated-a") adopted.resolve();
      });
      try {
        const result = await signIn.runnerHost.tokenStore.rotate({
          token: "token-a",
          userId: "user-a",
        });
        expect(result.outcome).toBe("applied");
        await adopted.promise;
        expect(signIn.auth.getCurrentSessionSnapshot().token).toBe("rotated-a");
      } finally {
        subscription.dispose();
      }
      act(() => signedIn("user-a"));
      expect(activeIds()).toEqual(expect.arrayContaining([success, failure]));
    } finally {
      signIn.dispose();
    }
  });

  it("dismisses toasts when another window's account is projected here", async () => {
    const signIn = await createRealSignInBinding();
    try {
      vi.useFakeTimers();
      render(<Toaster />);
      let old: string | number = "";
      act(() => {
        old = toast.success("Saved");
      });
      await renderPendingToasts();
      expect(screen.getByText("Saved")).toBeTruthy();
      await act(async () => {
        await signIn.projectSwitchTo("user-b");
      });
      expect(activeIds()).not.toContain(old);
    } finally {
      signIn.dispose();
    }
  });

  it("keeps the remaining toaster subscribed when another toaster unmounts", () => {
    const first = render(<Toaster />);
    render(<Toaster />);
    first.unmount();
    const old = toast.success("Saved");
    act(() => signedIn("user-b"));
    expect(activeIds()).not.toContain(old);
  });
});
