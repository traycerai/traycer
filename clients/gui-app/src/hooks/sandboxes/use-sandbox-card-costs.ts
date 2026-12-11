import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxControlUnavailableReason } from "@/hooks/sandboxes/use-sandbox-control-unavailable-reason";
import { sandboxCostsQueryOptions } from "@/hooks/sandboxes/use-sandbox-costs-query";

interface CardCostOwners {
  readonly mounted: symbol[];
  readonly listeners: Set<() => void>;
}

const registries = new WeakMap<
  QueryClient,
  WeakMap<object, Map<string, CardCostOwners>>
>();
const noAuthOwners: CardCostOwners = { mounted: [], listeners: new Set() };

function cardCostOwners(
  client: QueryClient,
  auth: object,
  userId: string,
): CardCostOwners {
  let byAuth = registries.get(client);
  if (byAuth === undefined) {
    byAuth = new WeakMap();
    registries.set(client, byAuth);
  }
  let byUser = byAuth.get(auth);
  if (byUser === undefined) {
    byUser = new Map();
    byAuth.set(auth, byUser);
  }
  let owners = byUser.get(userId);
  if (owners === undefined) {
    owners = { mounted: [], listeners: new Set() };
    byUser.set(userId, owners);
  }
  return owners;
}

/** One active poll per account/query client; other mounted cards read the same result. */
export function useSandboxCardCosts() {
  const queryClient = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const available = useSandboxControlUnavailableReason() === null;
  const owners = useMemo(
    () =>
      auth === null || userId === null
        ? noAuthOwners
        : cardCostOwners(queryClient, auth, userId),
    [queryClient, auth, userId],
  );
  const [id] = useState(() => Symbol("sandbox-card-cost"));
  useEffect(() => {
    owners.mounted.push(id);
    for (const listener of owners.listeners) listener();
    return () => {
      const index = owners.mounted.indexOf(id);
      if (index !== -1) owners.mounted.splice(index, 1);
      for (const listener of owners.listeners) listener();
    };
  }, [owners, id]);
  const subscribe = useCallback(
    (listener: () => void) => {
      owners.listeners.add(listener);
      return () => {
        owners.listeners.delete(listener);
      };
    },
    [owners],
  );
  const current = useCallback(() => owners.mounted[0] ?? null, [owners]);
  const owner = useSyncExternalStore(subscribe, current, current) === id;
  return useQuery(
    sandboxCostsQueryOptions(
      auth,
      userId,
      signedIn && available && userId !== null && owner,
    ),
  );
}
