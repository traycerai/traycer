import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("@/components/auth/auth-landing-page", () => ({
  AuthLandingPage: () => <div data-testid="auth-landing-stub">auth</div>,
}));

import { RootLandingPage } from "@/components/layout/root-landing-page";

describe("RootLandingPage", () => {
  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  it("renders the auth landing page while signed out", () => {
    render(<RootLandingPage />);

    expect(screen.queryByTestId("auth-landing-stub")).not.toBeNull();
  });

  it("keeps the auth landing page visible while an auth attempt is in flight", () => {
    useAuthStore.getState().setSigningIn("device");

    render(<RootLandingPage />);

    expect(screen.queryByTestId("auth-landing-stub")).not.toBeNull();
  });

  it("draws nothing itself once signed in: the landing body is the top-level tab host's, with no page of its own", () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "test-user",
        userName: "Test User",
        email: "test@example.com",
      },
      { userId: "test-user", username: "Test User" },
      [],
    );

    const { container } = render(<RootLandingPage />);

    expect(screen.queryByTestId("auth-landing-stub")).toBeNull();
    expect(container.childElementCount).toBe(0);
    expect(container.textContent).toBe("");
  });
});
