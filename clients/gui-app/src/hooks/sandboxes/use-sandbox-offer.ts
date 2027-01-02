import { useState } from "react";
import type { TaskHome } from "@/components/environments/task-environment-context";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import type { StageShape } from "@/lib/sandboxes/sandbox-stage-model";
import { useQuery, queryOptions } from "@tanstack/react-query";
import {
  previewRefreshDelay,
  readDraftPreview,
} from "@/hooks/environment/draft-preview";
import { negotiated, scopedIdentity } from "@/hooks/environment/scoped-authn";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  canCreateInSandboxHome,
  sandboxShapeForPreview,
} from "@/lib/sandboxes/scoped-sandbox";

export function useSandboxOffer(home: TaskHome, shape: StageShape | null) {
  const auth = useHostBinding()?.auth;
  const metadata = useAuthStore((s) => s.contextMetadata);
  const identity = scopedIdentity(metadata);
  const entry = identity?.directory.authorized.find(
    (item) => item.environmentId === home.id,
  );
  const sandboxShape = shape ? sandboxShapeForPreview(shape) : null;
  const [opening] = useState(() => crypto.randomUUID());
  const route =
    auth && identity && entry && sandboxShape
      ? { auth, identity, entry, sandboxShape, hostId: null }
      : null;
  const queryFn = () => {
    if (
      !route ||
      !canCreateInSandboxHome(route.entry) ||
      !negotiated(route.identity, "scoped.host.directory")
    )
      throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
    return readDraftPreview(route, []);
  };
  const query = useQuery(
    queryOptions({
      queryKey: [
        "sandbox",
        "offer",
        opening,
        identity?.userId,
        identity?.actingEnvironmentId,
        entry,
        sandboxShape,
      ],
      meta: signInReadMeta(identity?.userId ?? null, null),
      enabled: !!route,
      queryFn,
      retry: false,
      gcTime: 0,
      staleTime: Infinity,
      refetchInterval: (state) => {
        const data = state.state.data;
        return data && "expiresAtMs" in data
          ? previewRefreshDelay(data)
          : false;
      },
    }),
  );
  return {
    answer: route && !query.isFetching && !query.isError ? query.data : null,
    query,
  };
}
