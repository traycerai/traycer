import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";

const service = vi.hoisted(() => {
  let generation = 1;
  const listeners = new Set<() => void>();
  return {
    getIdentityGeneration: () => generation,
    onVoiceCallStandingChange(notify: () => void) {
      listeners.add(notify);
      return { dispose: () => listeners.delete(notify) };
    },
    advance() {
      generation++;
      for (const notify of listeners) notify();
    },
  };
});

vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useAuthService: () => service,
}));
vi.mock("@/components/settings/environment/configuration-source", () => ({
  useConfigurationSource: () => ({ kind: "pool", environmentId: "env" }),
  useCanEditConfiguration: () => true,
}));

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

it("updates the provider read when sign-out advances the generation but keeps the account", () => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
  });
  const { result } = renderHook(useCloudProviderKeyScope);
  const scope = result.current;
  act(() => service.advance());
  expect(result.current).toEqual({
    ...scope,
    identityGeneration: scope.identityGeneration + 1,
  });
});
