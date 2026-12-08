import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSkillEnvironmentRoute } from "../use-skill-environment-route";

const route = vi.hoisted(() => ({
  statusVersion: false as false | null | { major: number; minor: number },
  bindingSupport: true as boolean | null,
  bindingEnabled: [] as boolean[],
  ownSettings: false,
  binding: undefined as
    | {
        environment: {
          environmentId: string;
          ownerKind: "user" | "organization";
          label: string;
        };
      }
    | undefined,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: (_client: null, method: string) =>
    method === "environment.status" ? route.statusVersion : false,
}));
vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHostId: () => "host_this",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => route.bindingSupport,
}));
vi.mock("@/hooks/environment/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: (
    _client: null,
    _hostId: string,
    enabled: boolean,
  ) => {
    route.bindingEnabled.push(enabled);
    // A disabled read still answers from a primed cache.
    if (route.ownSettings) {
      return { kind: "own_settings", data: route.binding };
    }
    return { kind: "binding", query: { data: route.binding } };
  },
}));
const PERSONAL_BINDING = {
  environment: {
    environmentId: "env_me",
    ownerKind: "user" as const,
    label: "someone",
  },
};
beforeEach(() => {
  route.statusVersion = { major: 1, minor: 1 };
  route.bindingSupport = true;
  route.bindingEnabled = [];
  route.ownSettings = false;
  route.binding = PERSONAL_BINDING;
});

describe("useSkillEnvironmentRoute", () => {
  it("offers no environment audience for a Local computer", () => {
    route.ownSettings = true;

    const { result } = renderHook(() => useSkillEnvironmentRoute());

    expect(result.current.served).toBeNull();
  });

  it("reads a host that never answers environment.status as one that still writes the shared folder, and does not ask it what it serves", () => {
    route.statusVersion = false;

    const { result } = renderHook(() => useSkillEnvironmentRoute());

    expect(result.current.hostRunsEnvironments).toBe(false);
    expect(route.bindingEnabled).toEqual([false]);
    expect(result.current.served).toBeNull();
  });

  it("does not ask a host without the binding read what it serves", () => {
    route.bindingSupport = false;

    const { result } = renderHook(() => useSkillEnvironmentRoute());

    expect(route.bindingEnabled).toEqual([false]);
    expect(result.current.served).toBeNull();
  });
});
