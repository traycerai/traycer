import { useEffect } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  useWaiting,
  sameAccount,
  type Created,
} from "@/stores/settings/created-environments";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { useAuthService } from "@/lib/host";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import {
  useAuthStore,
  type AuthContextMetadata,
} from "@/stores/auth/auth-store";
function hasRead(metadata: AuthContextMetadata | null, id: string) {
  const identity = scopedIdentity(metadata);
  return identity?.directory.authorized.some(
    (home) => home.environmentId === id && home.capabilities.includes("read"),
  );
}

// Keep this reader outside the named directory. The sign-in can remain
// valid while a slow first page or failed continuation unmounts that list.
function Refresh({ entry }: { entry: Created }) {
  const auth = useAuthService();
  const visible = () =>
    hasRead(useAuthStore.getState().contextMetadata, entry.id);
  const { userId, id } = entry;
  const found = useAuthStore((state) => hasRead(state.contextMetadata, id));
  useEffect(() => {
    if (found)
      useWaiting.setState((rows) => rows.filter((row) => row !== entry), true);
  }, [entry, found]);
  const query = useQuery(
    queryOptions({
      queryKey: ["created-environment", userId, id],
      enabled: !found,
      queryFn: async () => {
        if (!sameAccount(userId) || visible()) return true;
        await auth.revalidateCurrentContextAfterInvalidation();
        if (sameAccount(userId) && !visible())
          throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
        return true;
      },
      retry: () => sameAccount(userId) && !visible(),
      gcTime: 0,
    }),
  );
  if (found) return null;
  return (
    <p className="text-ui-sm text-muted-foreground" role="status">
      {query.failureCount ? CLOUD_UNAVAILABLE_MESSAGE : "Loading…"}
    </p>
  );
}

export function CreatedEnvironmentRefresh() {
  const viewer = useAuthStore((state) =>
    state.status === "signed-in" &&
    state.contextMetadata?.actingEnvironmentId === undefined
      ? state.contextMetadata?.userId
      : undefined,
  );
  const entry = useWaiting((rows) => rows.find((row) => row.userId === viewer));
  return entry ? <Refresh key={entry.id} entry={entry} /> : null;
}
