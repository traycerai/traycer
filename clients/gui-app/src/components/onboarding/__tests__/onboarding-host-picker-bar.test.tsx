import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OnboardingHostPicker } from "@/components/onboarding/onboarding-host-picker-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

// The switcher reads the host binding for its update badges, and the bar opts
// into the liveness poll; this suite is about which rows the bar offers.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));

import {
  OnboardingHostPickerBar,
  OnboardingHostUnavailableNotice,
} from "@/components/onboarding/onboarding-host-picker";

afterEach(cleanup);

const LAPTOP = hostScopeOptionFixture({
  hostId: "laptop",
  name: "Laptop",
  isActive: true,
});
const DESKTOP = hostScopeOptionFixture({
  hostId: "desktop",
  name: "Desktop",
  isLocalMachine: false,
  isActive: false,
});
const SANDBOX = hostScopeOptionFixture({
  hostId: "sbx-awake",
  name: "Build box",
  isLocalMachine: false,
  isActive: false,
  connectable: true,
  kind: "sandbox",
  sandbox: {
    state: "awake",
    registryState: "awake",
    frozen: false,
    summary: sandboxSummaryFixture({ hostId: "sbx-awake", burst: false }),
    ownerKind: "unknown",
    teamOwned: false,
  },
});

function pickerOver(
  hosts: readonly HostScopeOption[],
  selected: HostScopeOption,
): OnboardingHostPicker {
  return {
    scope: hostScopeFixture({ host: selected, hosts }),
    recentIds: [],
    onSelectHost: () => false,
    hasExplicitPick: false,
    streamOnPickedHost: true,
  };
}

function renderBar(picker: OnboardingHostPicker): void {
  render(<OnboardingHostPickerBar picker={picker} className="" />);
}

describe("<OnboardingHostPickerBar />", () => {
  it("offers an awake sandbox as a tour host", () => {
    const onSelectHost = vi.fn();
    renderBar({
      ...pickerOver([LAPTOP, DESKTOP, SANDBOX], LAPTOP),
      onSelectHost,
    });
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(
      screen.getByTestId("settings-host-switcher-option-sbx-awake"),
    );
    expect(onSelectHost).toHaveBeenCalledWith(SANDBOX.hostId);
  });

  it("shows the selected sandbox name", () => {
    renderBar(pickerOver([LAPTOP, SANDBOX], SANDBOX));
    expect(screen.getByTestId("settings-host-switcher").textContent).toContain(
      "Build box",
    );
  });
});

it("shows the stage's reason and next step on a sandbox", () => {
  render(
    <OnboardingHostUnavailableNotice
      picker={pickerOver([LAPTOP, SANDBOX], SANDBOX)}
      refusal="This host is too old to scan."
    />,
  );
  expect(screen.getByText("This host is too old to scan.")).toBeDefined();
  expect(screen.getByText("Update Traycer on Build box.")).toBeDefined();
});
