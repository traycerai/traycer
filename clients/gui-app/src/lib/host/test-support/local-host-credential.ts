import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import * as localHost from "@/hooks/host/use-reactive-local-host-entry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";

export function localHostCredential(hostId: string) {
  const auth = useAuthStore.getState();
  const userId = auth.contextMetadata?.userId ?? "user-1";
  const local = vi
    .spyOn(localHost, "useReactiveLocalHostEntry")
    .mockReturnValue({
      ...mockLocalHostEntry,
      hostId,
    });
  onTestFinished(() => {
    local.mockRestore();
    if (auth.contextMetadata === null) useAuthStore.setState(auth, true);
    useHostCredentialStatusStore.setState({ reports: {} });
  });
  if (auth.contextMetadata === null)
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  const opening = () => true;
  return {
    local,
    report(state: HostCredentialState, canProvision: boolean | null) {
      act(() => {
        useHostCredentialStatusStore
          .getState()
          .report(
            hostId,
            state,
            userId,
            canProvision === null ? null : { opening, canProvision },
          );
      });
    },
  };
}
