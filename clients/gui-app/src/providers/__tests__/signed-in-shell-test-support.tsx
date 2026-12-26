import type { ReactNode } from "react";
import { HostRuntimeBootFallback } from "@/components/host/host-runtime-boot-fallback";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { useAuthStore } from "@/stores/auth/auth-store";

/** Shows `children` once the account gate of a signed-in window opens. */
export function SignedInShell(props: { readonly children: ReactNode }) {
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  return signedIn ? (
    <AccountPreferencesGate
      fallback={
        <HostRuntimeBootFallback onMenuOpenSettings={() => undefined} />
      }
    >
      {props.children}
    </AccountPreferencesGate>
  ) : null;
}
