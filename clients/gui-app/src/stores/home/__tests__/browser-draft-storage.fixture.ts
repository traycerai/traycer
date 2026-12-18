import { onTestFinished } from "vitest";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";

/** Exercise the browser storage boundary even in suites without an auth harness. */
export function installBrowserDraftOwner(userId: string): void {
  const { contextMetadata } = useAuthStore.getState();
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  onTestFinished(() => useAuthStore.setState({ contextMetadata }));
}

export function browserLandingDraftKey(): string {
  const owner = useAuthStore.getState().contextMetadata?.userId;
  if (!owner) throw new Error("A browser draft write needs an owner");
  return landingDraftKey(owner);
}
