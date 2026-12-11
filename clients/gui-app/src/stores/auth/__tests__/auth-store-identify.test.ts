import { afterEach, describe, expect, it, vi } from "vitest";
import { Analytics } from "@/lib/analytics";
import { useAuthStore } from "@/stores/auth/auth-store";

describe("auth store analytics identify", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.getState().setSignedOut();
  });

  it.each([
    { saved: "", sent: null },
    { saved: "   ", sent: null },
    { saved: "ada@example.com", sent: "ada@example.com" },
  ])(
    "identifies a profile whose email is '$saved' with $sent",
    ({ saved, sent }) => {
      const identify = vi
        .spyOn(Analytics.getInstance(), "identify")
        .mockReturnValue(true);

      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-1", userName: "Ada", email: saved },
          { userId: "user-1", username: "ada" },
          [],
        );

      expect(identify).toHaveBeenCalledWith("user-1", sent);
    },
  );
});
