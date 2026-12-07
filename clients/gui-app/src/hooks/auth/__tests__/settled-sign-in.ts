import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import type { RealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";

/**
 * The binding's `reenter` and `switchTo` resolve when the session lands; a
 * press's own check reads the auth service, which may follow a moment later.
 * These wait until it does, so a release never races the sign-in's end.
 */
export async function reenterAndSettle(
  signIn: RealSignInBinding,
): Promise<void> {
  const before = signIn.auth.chosenSignIn().identityGeneration;
  await signIn.reenter();
  await waitFor(() =>
    expect(signIn.auth.chosenSignIn().identityGeneration).toBeGreaterThan(
      before,
    ),
  );
}

export async function switchAndSettle(signIn: RealSignInBinding): Promise<void> {
  await signIn.switchTo("user-b");
  await waitFor(() =>
    expect(signIn.auth.chosenSignIn().userId).toBe("user-b"),
  );
}
