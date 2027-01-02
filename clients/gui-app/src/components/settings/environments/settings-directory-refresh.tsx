import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import { useAuthService } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

// The access feed invalidates the server's cache. A creation in another
// client has no corresponding push to a window already showing Settings.
export function SettingsDirectoryRefresh() {
  const visible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
  );
  const active = usePaneVisible();
  const person = useAuthStore((state) => {
    const metadata = state.contextMetadata;
    return state.status === "signed-in" &&
      !metadata?.actingEnvironmentId &&
      metadata?.scopedMethods?.has("scoped.directory.list")
      ? metadata.userId
      : null;
  });
  return visible && active && person ? (
    <ReadDirectory key={person} person={person} />
  ) : null;
}

function ReadDirectory({ person }: { person: string }) {
  const auth = useAuthService();
  const { refetch } = useQuery({
    ...authUserQueryOptions(auth, true, person),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnReconnect: "always",
    refetchOnMount: "always",
    retry: false,
  });
  // Electron can regain window focus without a visibility transition.
  useEffect(() => {
    const onFocus = () => {
      if (isDocumentVisible()) void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refetch]);
  return null;
}
