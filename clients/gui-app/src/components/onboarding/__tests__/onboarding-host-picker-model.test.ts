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
function picker(streamOnPickedHost: boolean): OnboardingHostPicker {
  return {
    scope: hostScopeFixture({ host: SANDBOX }),
    recentIds: [],
    onSelectHost: () => false,
    hasExplicitPick: true,
    streamOnPickedHost,
  };
}

describe("onboardingHostReadiness on a sandbox scope", () => {
  it("opens the tour on an awake sandbox", () => {
    expect(onboardingHostIsUsable(picker(true))).toBe(true);
  });

  it("waits for the picked sandbox's stream", () => {
    expect(onboardingHostReadiness(picker(false))).toBe("connecting");
  });
});
