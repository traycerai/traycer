import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { EnvironmentListRow } from "./environment-list-row";
import { useEffect } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  useWaiting,
  useReceipts,
  useCreatedPreview,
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
  useQuery(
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
  return null;
}

export function CreatedEnvironmentRefresh() {
  return useReceipts().map((entry) => <Refresh key={entry.id} entry={entry} />);
}

export function CreatedEnvironmentRows() {
  const entries = useReceipts();
  const selected = useCreatedPreview();
  const query = useEnvironmentsPageStore((state) =>
    state.searchQuery.trim().toLowerCase(),
  );
  const preview = useEnvironmentsPageStore((state) => state.previewEnvironment);
  const metadata = useAuthStore((state) => state.contextMetadata);
  return entries.map((entry) => {
    const label = entry.owner + " / " + entry.name;
    if (hasRead(metadata, entry.id) || !label.toLowerCase().includes(query))
      return null;
    return (
      <div key={entry.id} role="group" aria-label={entry.name}>
        <EnvironmentListRow
          testId={entry.id}
          selected={entry === selected}
          isActiveEnv={false}
          localLabel={null}
          tileKind={entry.pick.kind}
          hostIcon={null}
          title={entry.name}
          shortId={null}
          subtitle={entry.owner}
          trailingAction={null}
          onSelect={() => preview(entry.pick)}
        />
      </div>
    );
  });
}
