import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { BrowserViewBridge } from "@traycer-clients/shared/platform/browser-view";
import { browserMutationKeys, browserQueryKeys } from "@/lib/query-keys";

// Saving logins across restarts defaults on for the whole machine.
// Each window has its own bridge and receives no change notifications
// from other windows, so read on every mount.

/**
 * Key and fetch together, so the bridge the read depends on is named in the
 * key rather than closed over. The bridge is a shell singleton - built once at
 * bootstrap and handed down through `RunnerHostContext` - so this factory
 * returns a stable key across renders, and a method-only bridge hashes to `{}`
 * anyway (see {@link browserQueryKeys.saveLogins}), which keeps the
 * machine-wide pref in one entry.
 */
function saveLoginsQueryOptions(browserView: BrowserViewBridge | null) {
  return queryOptions<boolean>({
    queryKey: browserQueryKeys.saveLogins(browserView),
    queryFn: async (): Promise<boolean> => {
      // Unreachable while `enabled` gates the fetch on the same condition; the
      // bridge is nullable, so the read has to say so rather than assert.
      if (browserView === null) {
        throw new Error("This machine has no browser bridge.");
      }
      return browserView.getSaveLogins();
    },
    enabled: browserView !== null,
    staleTime: 0,
    refetchOnMount: "always",
    // Override the app default so mounted tours and toasts pick up changes
    // from other windows on refocus. Until then their cached value may lag.
    refetchOnWindowFocus: true,
    // One machine-local read: a retry would only delay the toggle's answer.
    retry: false,
  });
}

export interface BrowserSaveLoginsController {
  /** Null until the first read settles, and after a read that failed. */
  readonly enabled: boolean | null;
  /** A set call is in flight. */
  readonly pending: boolean;
  /**
   * Resolves to the value the machine SETTLED on, or null when nothing was
   * written (no bridge, a call already in flight, or a refused write), so a
   * caller acting on "now enabled" acts on the truth rather than the request.
   */
  readonly setEnabled: (enabled: boolean) => Promise<boolean | null>;
}

/**
 * The read half on its own, for surfaces that only ask whether saving is on
 * (the tour's login-import act, the announcement toast) and have no toggle
 * to write it with. Same query entry as the controller, so a toggle flipped
 * in Settings is what these read next.
 */
export function useBrowserSaveLoginsEnabled(
  browserView: BrowserViewBridge | null,
): boolean | null {
  const saveLogins = useQuery(saveLoginsQueryOptions(browserView));
  return saveLogins.isError || saveLogins.data === undefined
    ? null
    : saveLogins.data;
}

export function useBrowserSaveLogins(
  browserView: BrowserViewBridge | null,
): BrowserSaveLoginsController {
  const queryClient = useQueryClient();
  const enabled = useBrowserSaveLoginsEnabled(browserView);
  const setSaveLogins = useMutation<boolean, Error, boolean>({
    mutationKey: browserMutationKeys.setSaveLogins(),
    mutationFn: async (next: boolean): Promise<boolean> => {
      if (browserView === null) {
        throw new Error("This machine has no browser bridge.");
      }
      return browserView.setSaveLogins(next);
    },
    // The SETTLED value, not the requested one: a desktop that kept a different
    // answer is the authority on what this machine now does.
    onSuccess: (settled) => {
      queryClient.setQueryData<boolean>(
        browserQueryKeys.saveLogins(browserView),
        settled,
      );
    },
    // A refused write settled nothing, so the toggle goes back to whatever the
    // machine still holds - re-read rather than reconstructed here, which is
    // what keeps this hook from carrying a second copy of the truth.
    onError: () => {
      void queryClient.invalidateQueries({
        queryKey: browserQueryKeys.saveLogins(browserView),
      });
    },
  });

  return {
    enabled,
    pending: setSaveLogins.isPending,
    setEnabled: async (next: boolean) => {
      if (browserView === null || setSaveLogins.isPending) return null;
      return setSaveLogins.mutateAsync(next).catch(() => null);
    },
  };
}
