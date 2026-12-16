import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { isRefusingHostClient } from "@/lib/host/binding-host-client";

/** Marks a held read's own cache entry, after the host's entry's key. */
const HELD_READ = "held-read";

/**
 * The options that hold a host read through a refusing client
 * (`refusingHostBinding`), or none for any other client. A held read never
 * starts, and it shows what the host's entry holds from an entry of its own:
 * TanStack runs an entry's fetch with the options its observers set last, so
 * on the host's entry another surface's fetch could run on the refusing
 * client, or a fetch this read set off could go out on another surface's.
 */
export function heldHostReadOptions<TData>(
  client: object | null,
  queryClient: QueryClient,
  queryKey: QueryKey,
): {
  readonly queryKey: QueryKey;
  readonly enabled: false;
  readonly placeholderData: () => TData | undefined;
} | null {
  if (!isRefusingHostClient(client)) return null;
  return {
    queryKey: [...queryKey, HELD_READ],
    enabled: false,
    placeholderData: () => queryClient.getQueryData<TData>(queryKey),
  };
}
