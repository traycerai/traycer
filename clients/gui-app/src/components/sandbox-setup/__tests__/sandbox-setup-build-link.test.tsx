import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { SandboxSetupBuilds } from "../sandbox-setup-builds";
import {
  platformSetupSettings,
  type PlatformSetupSettings,
} from "../sandbox-setup-platforms";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));

vi.mock("@/stores/auth/auth-store", () => {
  const value = { contextMetadata: null, status: "signed-out" };
  return {
    useAuthStore: Object.assign(
      (selector: (held: typeof value) => unknown) => selector(value),
      { getState: () => value, subscribe: () => () => undefined },
    ),
  };
});

const linuxAnchor = sandboxSetupBuildAnchor("linux");
const windowsAnchor = sandboxSetupBuildAnchor("windows");

function build(
  os: SandboxSetupBuild["os"],
  endedAt: number,
): SandboxSetupBuild {
  return {
    buildId: `${os}-${endedAt}`,
    versionId: `${os}-version`,
    buildNumber: endedAt,
    reason: "approved",
    os,
    turnOnCount: 1,
    approvalNumber: 1,
    startedAt: endedAt,
    endedAt,
    imageCreatedAt: endedAt,
    costMillicredits: 0,
    payer: null,
    state: "built",
    stage: "ready",
    failedStep: null,
    failureKind: null,
  };
}

function platform(
  os: SandboxSetupBuild["os"],
  endedAt: readonly number[],
): PlatformSetupSettings {
  return platformSetupSettings({
    target: { environmentId: "setup-environment", os },
    settings: {
      setup: { enabled: true, turnOnCount: 1 },
      canEdit: true,
      waiting: [],
      approved: null,
      running: null,
      history: [],
    },
    builds: endedAt.map((at) => build(os, at)),
  });
}

function renderBuilds(platforms: readonly PlatformSetupSettings[]): void {
  render(
    <SandboxSetupBuilds
      platforms={platforms}
      now={100}
      useBuild={{
        start: () => undefined,
        pendingBuildId: null,
        failed: false,
      }}
      fix={{
        fixFor: () => null,
        pendingBuildId: null,
        failedBuildId: null,
      }}
      onOpenLog={() => undefined}
    />,
  );
}

/** The anchor of each row drawn, newest build first. */
function rowAnchors(): (string | null)[] {
  return within(screen.getByRole("region", { name: "Builds" }))
    .getAllByRole("listitem")
    .filter((row) => within(row).queryByText("Show older") === null)
    .map((row) => row.getAttribute("data-settings-anchor"));
}

afterEach(() => {
  cleanup();
  useSettingsSearchStore.setState({ pendingReveal: null });
});

describe("the build rows a link can open", () => {
  it("anchors only the newest build of each system", () => {
    renderBuilds([platform("linux", [4, 2, 1]), platform("windows", [5, 3])]);

    expect(rowAnchors()).toEqual([
      windowsAnchor,
      linuxAnchor,
      null,
      null,
      null,
    ]);
  });

  it("shows the list down to a linked system's newest build, and keeps it shown", () => {
    renderBuilds([
      platform("linux", [15, 14, 13, 12, 11, 10]),
      platform("windows", [1]),
    ]);
    const firstPage = [linuxAnchor, null, null, null, null];
    expect(rowAnchors()).toEqual(firstPage);
    const downToWindows = [...firstPage, null, windowsAnchor];

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("sandboxes", windowsAnchor);
    });
    expect(rowAnchors()).toEqual(downToWindows);

    act(() => {
      useSettingsSearchStore.setState({ pendingReveal: null });
    });
    expect(rowAnchors()).toEqual(downToWindows);
  });
});
