import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import type { HostOverrideSummaryHost } from "@/hooks/environment/use-host-overrides-summary-query";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  summaryByHostIdFromAnswer,
} from "@/components/settings/hosts/hosts-page-model";

const HOST_ID = "linux-vm";

function linuxVmRecord(): EnvironmentHostRecordV13 {
  return {
    hostId: HOST_ID,
    hostLabel: "Linux VM",
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: "personal",
    boundAt: 1,
    reachable: true,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    appVersion: "2.0.1",
    latestAvailableVersion: null,
    sandboxState: null,
    updatesExternallyManaged: false,
    overrideCount: 1,
  };
}

const SCROLL_PANE = "hosts-virtual-scroll";

function paneHeight(element: Element): number {
  return element.getAttribute("data-testid") === SCROLL_PANE ? 640 : 36;
}

function restoreProperty(
  target: object,
  key: "getBoundingClientRect" | "offsetHeight" | "clientHeight",
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function installListLayout(): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousOffset = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  const previousClient = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Element): DOMRect {
      return new DOMRect(0, 0, 280, paneHeight(this));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousOffset);
    restoreProperty(HTMLElement.prototype, "clientHeight", previousClient);
  };
}

let restoreListLayout: (() => void) | null = null;

function renderClearedList(
  data: readonly HostOverrideSummaryHost[] | undefined,
): boolean {
  const record = linuxVmRecord();
  const summaryByHostId = summaryByHostIdFromAnswer(data);
  const rows = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [record],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [],
    listedSandboxes: null,
    summaryByHostId,
  });
  expect(rows.envHosts).toHaveLength(1);
  const host = rows.envHosts[0];
  expect(host.hostId).toBe(HOST_ID);
  expect(record.overrideCount).toBe(1);
  const presentation = buildHostsListPresentation({
    envName: "Personal",
    envHosts: rows.envHosts,
    stillLocalHosts: [],
    query: "",
    differs: true,
    hostFilter: [HOST_ID],
    hostFilterLabel: "Differs on Linux VM",
    stickHostId: HOST_ID,
    summaryByHostId,
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: false,
  });
  render(
    <HostsListPane
      presentation={presentation}
      selectedHostId={HOST_ID}
      query=""
      differs
      listSegment="computers"
      canEdit
      reveal={null}
      onQueryChange={() => undefined}
      onToggleDiffers={() => undefined}
      onClearHostFilter={() => undefined}
      onSelectListSegment={() => undefined}
      onSelectHost={() => undefined}
      onExpandSuspended={() => undefined}
      onShowMoreOffline={() => undefined}
      onShowLocalOffline={() => undefined}
      onOpenRemoveOffline={() => undefined}
    />,
  );
  return host.hasDifferences;
}

describe("Hosts list after the last override is removed", () => {
  beforeEach(() => {
    restoreListLayout = installListLayout();
  });

  afterEach(() => {
    cleanup();
    if (restoreListLayout !== null) {
      restoreListLayout();
      restoreListLayout = null;
    }
  });

  it("reads No differences when the summary omits the host", () => {
    expect(renderClearedList([{ hostId: "other-host", entries: [] }])).toBe(
      false,
    );
    expect(screen.getByText("· No differences")).toBeTruthy();
    expect(screen.queryByText("· 1 of 1")).toBeNull();
    expect(screen.getByTestId(`hosts-list-row-${HOST_ID}`)).toBeTruthy();
    expect(screen.getByText("Linux VM")).toBeTruthy();
    expect(screen.getByText("Matches Personal")).toBeTruthy();
  });

  it("reads No differences when the summary lists the host with no entries", () => {
    expect(renderClearedList([{ hostId: HOST_ID, entries: [] }])).toBe(false);
    expect(screen.getByText("· No differences")).toBeTruthy();
    expect(screen.queryByText("· 1 of 1")).toBeNull();
    expect(screen.getByTestId(`hosts-list-row-${HOST_ID}`)).toBeTruthy();
    expect(screen.getByText("Matches Personal")).toBeTruthy();
  });

  it("keeps 1 of 1 while the summary has not loaded and the directory still counts one", () => {
    expect(renderClearedList(undefined)).toBe(true);
    expect(screen.getByText("· 1 of 1")).toBeTruthy();
    expect(screen.queryByText("· No differences")).toBeNull();
    expect(screen.getByTestId(`hosts-list-row-${HOST_ID}`)).toBeTruthy();
    expect(screen.queryByText("Matches Personal")).toBeNull();
  });
});
