import { useEffect } from "react";
import { setWebAppHint } from "@traycer-clients/shared/auth/web-session/web-app-hint";
import { hostedSignIn } from "@/lib/auth/hosted-sign-in";
import { noteAppDataPerson } from "@/lib/auth/web-sign-out-cleanup";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Keeps the website's note of whose app data this browser holds, and renews the
 * hint that shows traycer.ai the app is used here.
 */
export function AppDataPersonMount(): null {
  const { tokenStore } = useRunnerHost();
  const userId = useAuthStore((state) =>
    state.status === "signed-in" ? (state.profile?.userId ?? null) : null,
  );
  useEffect(() => {
    if (!hostedSignIn() || userId === null) return;
    setWebAppHint();
    void noteAppDataPerson(userId, tokenStore);
  }, [tokenStore, userId]);
  return null;
}
