import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSkillEnvironmentRoute } from "../use-skill-environment-route";

const route = vi.hoisted(() => ({
  status: false as false | null | { major: number; minor: number },
}));
vi.mock("@/lib/host", () => ({ useHostClient: () => null }));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => route.status,
}));
describe("useSkillEnvironmentRoute", () => {
  it.each([
    [null, null],
    [false, false],
    [{ major: 1, minor: 1 }, true],
  ] as const)("reads environment support", (status, expected) => {
    route.status = status;
    expect(
      renderHook(() => useSkillEnvironmentRoute()).result.current
        .hostRunsEnvironments,
    ).toBe(expected);
  });
});
