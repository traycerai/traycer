import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
} from "@/components/settings/hosts/hosts-page-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { OFFLINE_SANDBOXES_PAGE } from "@/stores/settings/hosts-page-store";

function failedSandbox(place: number): EnvironmentHostRecordV13 {
  return {
    hostId: `host-${place}`,
    hostLabel: `box-${place}`,
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: "sandbox",
    boundAt: 1,
    reachable: false,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    sandboxState: "failed",
    appVersion: "1.0.0",
    latestAvailableVersion: null,
  };
}

/** The list over its own count of offline sandboxes shown, as the page holds it. */
function OfflineSandboxes(props: { readonly total: number }): ReactNode {
  const [offlineShown, setOfflineShown] = useState(0);
  const places = Array.from({ length: props.total }, (_, place) => place);
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: true,
    envRecords: places.map(failedSandbox),
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [],
    listedSandboxes: places.map((place) =>
      sandboxSummaryFixture({
        id: `sbx-${place}`,
        hostId: `host-${place}`,
        displayName: `box-${place}`,
        state: "failed",
      }),
    ),
    summaryByHostId: new Map(),
  });
  return (
    <HostsListPane
      presentation={buildHostsListPresentation({
        envName: "Personal",
        envHosts,
        stillLocalHosts: [],
        query: "",
        differs: false,
        hostFilter: null,
        hostFilterLabel: null,
        stickHostId: null,
        summaryByHostId: new Map(),
        listSegment: "sandboxes",
        suspendedExpanded: false,
        offlineShown,
        localOfflineShown: false,
      })}
      selectedHostId={null}
      query=""
      differs={false}
      listSegment="sandboxes"
      reveal={null}
      onQueryChange={() => undefined}
      onToggleDiffers={() => undefined}
      onClearHostFilter={() => undefined}
      onSelectListSegment={() => undefined}
      onSelectHost={() => undefined}
      onExpandSuspended={() => undefined}
      onShowMoreOffline={() =>
        setOfflineShown((shown) => shown + OFFLINE_SANDBOXES_PAGE)
      }
      onShowLocalOffline={() => undefined}
      onFoldGroup={() => setOfflineShown(0)}
      onOpenRemoveOffline={() => undefined}
    />
  );
}

// jsdom has no layout, and the virtual list draws only what has a height.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(280);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testid === "hosts-virtual-scroll" ? 640 : 36;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Hide on the offline sandboxes", () => {
  it.each([
    { total: 3, showing: "all of them" },
    { total: OFFLINE_SANDBOXES_PAGE + 3, showing: "some of them" },
  ])("puts the focus on Show, with $showing shown", ({ total }) => {
    render(<OfflineSandboxes total={total} />);
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    const hide = screen.getByRole("button", { name: "Hide" });
    hide.focus();
    fireEvent.click(hide);
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show" }),
    );
  });
});
