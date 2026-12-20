import type { QueryClient } from "@tanstack/react-query";
import { environmentMutationKeys } from "@/lib/query-keys";

/** Only a void operation crosses the mutation cache. Drop the closure at dispatch. */
export async function runConnectorOperation(
  client: QueryClient,
  run: () => Promise<void>,
): Promise<void> {
  let action: (() => Promise<void>) | null = run;
  const mutation = client
    .getMutationCache()
    .build<void, Error, void, unknown>(client, {
      mutationKey: environmentMutationKeys.connectorReturn(),
      retry: false,
      networkMode: "always",
      gcTime: 0,
      mutationFn: async () => {
        const once = action;
        action = null;
        await once?.();
      },
    });
  try {
    await mutation.execute(undefined);
  } finally {
    client.getMutationCache().remove(mutation);
  }
}
