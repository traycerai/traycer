import { useAuthStore } from "@/stores/auth/auth-store";

/** The chat session and the draft store must see the same viewer before mount. */
export function signInComposerViewer(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Person", email: "person@example.invalid" },
      { userId, username: "Person" },
      [],
    );
}
