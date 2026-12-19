import { describe, expect, it } from "vitest";
import {
  onboardingHostIsUsable,
  onboardingHostReadiness,
  type OnboardingHostPicker,
} from "@/components/onboarding/onboarding-host-picker-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const PERSONAL = hostScopeOptionFixture({ hostId: "laptop", name: "Laptop" });
const SANDBOX = hostScopeOptionFixture({
  hostId: "sbx-1",
  name: "Build box",
  kind: "sandbox",
  connectable: true,
  sandbox: {
    state: "awake",
    registryState: "awake",
    frozen: false,
    summary: sandboxSummaryFixture({ hostId: "sbx-1", burst: false }),
    ownerKind: "unknown",
    teamOwned: false,
  },
});
function picker(input: {
  readonly host: typeof PERSONAL | null;
  readonly hasExplicitPick: boolean;
  readonly streamOnPickedHost: boolean;
}): OnboardingHostPicker {
  return {
    scope: hostScopeFixture({
      host: input.host,
      hosts: input.host === null ? [] : [input.host],
    }),
    recentIds: [],
    onSelectHost: () => false,
    hasExplicitPick: input.hasExplicitPick,
    streamOnPickedHost: input.streamOnPickedHost,
  };
}

describe("onboardingHostReadiness on a sandbox scope", () => {
  it("opens the tour on an awake sandbox", () => {
    expect(
      onboardingHostIsUsable(
        picker({
          host: SANDBOX,
          hasExplicitPick: true,
          streamOnPickedHost: true,
        }),
      ),
    ).toBe(true);
  });

  it("waits for the picked sandbox's stream", () => {
    expect(
      onboardingHostReadiness(
        picker({
          host: SANDBOX,
          hasExplicitPick: true,
          streamOnPickedHost: false,
        }),
      ),
    ).toBe("connecting");
  });
});
