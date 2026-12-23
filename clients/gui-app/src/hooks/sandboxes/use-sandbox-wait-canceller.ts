import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The signed-in account, while this window can cancel a sandbox's wait for
 * room; `null` where it cannot, so a wait drawn here offers no Cancel of its own.
 */
export function useSandboxWaitCanceller(): string | null {
  const binding = useHostBinding();
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  return binding?.auth.supportsCapacityWait?.() === true ? userId : null;
}
