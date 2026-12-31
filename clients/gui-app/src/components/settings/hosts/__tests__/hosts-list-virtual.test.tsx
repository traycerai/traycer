import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { type ReactElement } from "react";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import {
  HostsListPane,
  type HostsListPaneProps,
} from "@/components/settings/hosts/hosts-list";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";

const HOST_COUNT = 283;
const ROW_ESTIMATE_PX = 36;

function computerRow(
  hostId: string,
  name: string,
  hasDifferences: boolean,
): HostListRowItem {
  return {
    hostId,
    name,
    shortId: hostId.slice(0, 4),
    isDuplicateName: false,
    displayLabel: name,
    kind: "computer",
    isPersonalComputer: true,
    isStillLocal: false,
    localLabel: null,
    platformLabel: "macOS",
    dotTone: "online",
    isOnline: true,
    statusWord: null,
    sandboxState: null,
    sandboxBucket: null,
    isAutomationSandbox: false,
    sandboxSummary: null,
    currentVersion: "1.0.0",
    desiredVersion: null,
    latestAvailableVersion: null,
    updatesExternallyManaged: false,
    policyRoute: { kind: "registry" },
    canUpdate: false,
    isQueuedForUpdate: false,
    versionFacts: null,
    hasDifferences,
  };
}

function manyComputers(count: number): HostListRowItem[] {
  const hosts: HostListRowItem[] = [];
  for (let index = 0; index < count; index += 1) {
    const hostId = `h${String(index).padStart(3, "0")}`;
    hosts.push(computerRow(hostId, `Computer ${hostId}`, false));
  }
  return hosts;
}

function present(input: {
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly query: string;
  readonly ownOnly: boolean;
  readonly localOfflineShown: boolean;
}): HostsListPresentation {
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts: input.envHosts,
    stillLocalHosts: input.stillLocalHosts,
    query: input.query,
    ownOnly: input.ownOnly,
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: input.localOfflineShown,
  });
}

type PaneOptions = Pick<
  HostsListPaneProps,
  | "query"
  | "ownOnly"
  | "reveal"
  | "onQueryChange"
  | "onOwnOnlyChange"
  | "onShowLocalOffline"
> &
  Partial<Pick<HostsListPaneProps, "onSelectListSegment">>;

function pane(
  presentation: HostsListPresentation,
  extra: PaneOptions,
): ReactElement {
  return (
    <HostsListPane
      presentation={presentation}
      selectedHostId={null}
      query={extra.query}
      ownOnly={extra.ownOnly}
      listSegment="computers"
      reveal={extra.reveal}
      onQueryChange={extra.onQueryChange}
      onOwnOnlyChange={extra.onOwnOnlyChange}
      onSelectListSegment={extra.onSelectListSegment ?? (() => undefined)}
      onSelectHost={() => undefined}
      onExpandSuspended={() => undefined}
      onShowMoreOffline={() => undefined}
      onShowLocalOffline={extra.onShowLocalOffline}
      onFoldGroup={() => undefined}
      onOpenRemoveOffline={() => undefined}
    />
  );
}

function renderPane(
  presentation: HostsListPresentation,
  extra: PaneOptions,
): void {
  render(pane(presentation, extra));
}

function computerPane(
  envHosts: readonly HostListRowItem[],
  query: string,
  reveal: HostsListPaneProps["reveal"],
  onQueryChange: HostsListPaneProps["onQueryChange"],
): ReactElement {
  return pane(
    present({
      envHosts,
      stillLocalHosts: [],
      query,
      ownOnly: false,
      localOfflineShown: false,
    }),
    {
      query,
      ownOnly: false,
      reveal,
      onQueryChange,
      onOwnOnlyChange: () => undefined,
      onShowLocalOffline: () => undefined,
    },
  );
}

function hostButtons(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      "button[data-testid^='hosts-list-row-h']",
    ),
  ];
}

function readScrollTop(parts: readonly unknown[]): number | null {
  const first = parts[0];
  if (typeof first === "object" && first !== null && "top" in first) {
    const top = first.top;
    return typeof top === "number" ? top : null;
  }
  const second = parts[1];
  return typeof second === "number" ? second : null;
}

function restoreProperty(
  target: object,
  key: string,
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function isScrollPane(element: Element): boolean {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll";
}

function elementExtent(element: Element, axis: "width" | "height"): number {
  if (axis === "width") {
    return 280;
  }
  if (isScrollPane(element)) return 640;
  if (
    element.hasAttribute("data-index") &&
    element.querySelector('[data-testid="hosts-list-row-tall"]') !== null
  ) {
    return 2 * ROW_ESTIMATE_PX;
  }
  return ROW_ESTIMATE_PX;
}

function contentHeight(element: HTMLElement): number {
  const child = element.firstElementChild;
  if (child instanceof HTMLElement) {
    const parsed = Number.parseFloat(child.style.height);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 640;
}

function installScrollExtent(
  key: "clientHeight" | "scrollHeight",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      if (!isScrollPane(this)) {
        return 36;
      }
      return key === "clientHeight" ? 640 : contentHeight(this);
    },
  });
  return previous;
}

function installAxis(
  key: "offsetWidth" | "offsetHeight",
  axis: "width" | "height",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      return elementExtent(this, axis);
    },
  });
  return previous;
}

function installVirtualLayout(scrollTops: number[]): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousScrollTo = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTo",
  );
  const previousWidth = installAxis("offsetWidth", "width");
  const previousHeight = installAxis("offsetHeight", "height");
  const previousClientHeight = installScrollExtent("clientHeight");
  const previousScrollHeight = installScrollExtent("scrollHeight");
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: Element): DOMRect {
      return new DOMRect(0, 0, 280, elementExtent(this, "height"));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, ...parts: readonly unknown[]): void {
      const top = readScrollTop(parts);
      if (top === null || this.scrollTop === top) {
        return;
      }
      scrollTops.push(top);
      this.scrollTop = top;
      this.dispatchEvent(new Event("scroll"));
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "scrollTo", previousScrollTo);
    restoreProperty(HTMLElement.prototype, "offsetWidth", previousWidth);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousHeight);
    restoreProperty(
      HTMLElement.prototype,
      "clientHeight",
      previousClientHeight,
    );
    restoreProperty(
      HTMLElement.prototype,
      "scrollHeight",
      previousScrollHeight,
    );
  };
}

let scrollTops: number[] = [];
let restoreLayout: (() => void) | null = null;

function record(input: {
  readonly hostId: string;
  readonly hostLabel: string;
  readonly overrideCount: number;
}): EnvironmentHostRecordV13 {
  return {
    hostId: input.hostId,
    hostLabel: input.hostLabel,
    hostPlatform: "darwin",
    enrolledByUserId: "user-1",
    kind: "personal",
    boundAt: 1,
    reachable: true,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    overrideCount: input.overrideCount,
  };
}

function rowsFromRecords(
  records: readonly EnvironmentHostRecordV13[],
  stillLocalRows: BuildHostsPageRowsInput["stillLocalRows"],
): {
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly latestVersion: string | null;
} {
  return buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: records,
    fallbackMembers: [],
    stillLocalRows,
    scopeHosts: [],
    listedSandboxes: [],
    summaryByHostId: null,
  });
}

describe("Hosts list virtualization, search, own settings, and short ids", () => {
  beforeEach(() => {
    scrollTops = [];
    restoreLayout = installVirtualLayout(scrollTops);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    restoreLayout?.();
    restoreLayout = null;
  });

  it.each(["Can't reach", "Setting up", "Failed", "Update required"])(
    "keeps %s visible alongside accessible own settings",
    (statusWord) => {
      render(
        computerPane(
          [
            { ...computerRow("check", "Work", true), statusWord },
            ...manyComputers(8),
          ],
          "",
          null,
          () => undefined,
        ),
      );
      const row = screen.getByRole("button", {
        name: new RegExp("Work.*Own settings.*" + statusWord),
      });
      expect(row.contains(screen.getByText(statusWord))).toBe(true);
      expect(
        screen.getByText("Own settings").closest(".sr-only"),
      ).not.toBeNull();
    },
  );
  it("virtualizes 283 hosts and scrolls the revealed row into the window", () => {
    const envHosts = manyComputers(HOST_COUNT);
    const presentation = present({
      envHosts,
      stillLocalHosts: [],
      query: "",
      ownOnly: false,
      localOfflineShown: false,
    });
    expect(presentation.virtualItems).toHaveLength(HOST_COUNT);
    const handlers = {
      query: "",
      ownOnly: false,
      reveal: null,
      onQueryChange: () => undefined,
      onOwnOnlyChange: () => undefined,
      onShowLocalOffline: () => undefined,
    };
    const view = render(
      <HostsListPane
        presentation={presentation}
        selectedHostId={null}
        query=""
        ownOnly={false}
        listSegment="computers"
        reveal={null}
        onQueryChange={handlers.onQueryChange}
        onOwnOnlyChange={handlers.onOwnOnlyChange}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={handlers.onShowLocalOffline}
        onFoldGroup={() => undefined}
        onOpenRemoveOffline={() => undefined}
      />,
    );
    const scroll = screen.getByTestId("hosts-virtual-scroll");
    const sized = scroll.firstElementChild;
    expect(sized?.getAttribute("style") ?? "").toContain(
      `${HOST_COUNT * ROW_ESTIMATE_PX}px`,
    );
    const firstPaint = hostButtons();
    expect(firstPaint.length).toBeGreaterThan(0);
    expect(firstPaint.length).toBeLessThan(80);
    expect(
      firstPaint.some(
        (button) =>
          button.getAttribute("data-testid") === "hosts-list-row-h000",
      ),
    ).toBe(true);
    expect(
      firstPaint.some(
        (button) =>
          button.getAttribute("data-testid") === "hosts-list-row-h282",
      ),
    ).toBe(false);

    view.rerender(
      <HostsListPane
        presentation={presentation}
        selectedHostId={null}
        query=""
        ownOnly={false}
        listSegment="computers"
        reveal={{ hostId: "h282", at: 1 }}
        onQueryChange={handlers.onQueryChange}
        onOwnOnlyChange={handlers.onOwnOnlyChange}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={handlers.onShowLocalOffline}
        onFoldGroup={() => undefined}
        onOpenRemoveOffline={() => undefined}
      />,
    );
    expect(scrollTops.some((top) => top >= 200 * ROW_ESTIMATE_PX)).toBe(true);
    expect(hostButtons().length).toBeLessThan(80);
    expect(screen.getByTestId("hosts-list-row-h282")).toBeTruthy();
    expect(screen.queryByTestId("hosts-list-row-h000")).toBeNull();
  });

  it("drops a measured height when an offscreen host is replaced", () => {
    const hosts = manyComputers(HOST_COUNT);
    const withTall = [computerRow("tall", "Tall", false), ...hosts.slice(1)];
    const onQueryChange = vi.fn();
    const view = render(computerPane(withTall, "", null, onQueryChange));
    const scroll = screen.getByTestId("hosts-virtual-scroll");
    expect(contentHeight(scroll)).toBe((HOST_COUNT + 1) * ROW_ESTIMATE_PX);
    view.rerender(
      computerPane(withTall, "", { hostId: "h282", at: 1 }, onQueryChange),
    );
    expect(screen.queryByTestId("hosts-list-row-tall")).toBeNull();
    view.rerender(computerPane(hosts, "", null, onQueryChange));
    expect(screen.queryByTestId("hosts-list-row-h000")).toBeNull();
    expect(contentHeight(scroll)).toBe(HOST_COUNT * ROW_ESTIMATE_PX);
  });

  it("moves focus and selects the next host kind with ArrowRight", () => {
    const built = rowsFromRecords(
      [
        record({ hostId: "computer", hostLabel: "Computer", overrideCount: 0 }),
        {
          ...record({
            hostId: "sandbox",
            hostLabel: "Sandbox",
            overrideCount: 0,
          }),
          kind: "sandbox",
          sandboxState: "awake",
        },
      ],
      [],
    );
    const presentation = present({
      envHosts: built.envHosts,
      stillLocalHosts: [],
      query: "",
      ownOnly: false,
      localOfflineShown: false,
    });
    const onSelectListSegment = vi.fn();
    vi.useFakeTimers();
    renderPane(presentation, {
      query: "",
      ownOnly: false,
      reveal: null,
      onQueryChange: () => undefined,
      onOwnOnlyChange: () => undefined,
      onShowLocalOffline: () => undefined,
      onSelectListSegment,
    });
    const computers = screen.getByRole("tab", { name: /Computers/ });
    expect(
      computers.closest('[role="tablist"]')?.getAttribute("aria-label"),
    ).toBe("Host kinds");
    expect(computers.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").id).toBe(
      computers.getAttribute("aria-controls"),
    );
    act(() => computers.focus());
    fireEvent.keyDown(computers, { key: "ArrowRight" });
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: /Sandboxes/ }),
    );
    expect(onSelectListSegment).toHaveBeenCalledWith("sandboxes");
  });

  it("does not repeat a reveal on refresh but accepts a fresh reveal token", () => {
    const envHosts = manyComputers(HOST_COUNT);
    const reveal = { hostId: "h282", at: 1 };
    const onQueryChange = vi.fn();
    const filteredPane = (
      query: string,
      request: HostsListPaneProps["reveal"],
    ): ReactElement => computerPane(envHosts, query, request, onQueryChange);
    const view = render(filteredPane("no match", reveal));
    const scroll = screen.getByTestId("hosts-virtual-scroll");
    expect(scrollTops).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Clear search" }).closest("label"),
    ).toBeNull();

    view.rerender(filteredPane("Computer", reveal));
    expect(scroll.scrollTop).toBeGreaterThanOrEqual(200 * ROW_ESTIMATE_PX);

    scroll.scrollTop = 0;
    fireEvent.scroll(scroll);
    view.rerender(filteredPane("Computer", reveal));
    expect(scroll.scrollTop).toBe(0);

    view.rerender(filteredPane("Computer", { ...reveal }));
    expect(scroll.scrollTop).toBeGreaterThanOrEqual(200 * ROW_ESTIMATE_PX);
  });

  it("shows a sandbox-only fleet directly but keeps Computers for Still local", () => {
    const records = ["first", "second"].map((hostId) => ({
      ...record({ hostId, hostLabel: hostId, overrideCount: 0 }),
      kind: "sandbox" as const,
      sandboxState: "awake",
    }));
    const rows = rowsFromRecords(records, []);
    const emptySearch = { query: "", ownOnly: false, localOfflineShown: false };
    const sandboxOnly = present({ ...emptySearch, ...rows });
    expect(sandboxOnly.segmentToggleVisible).toBe(false);
    expect(sandboxOnly.searchVisible).toBe(false);
    expect(
      sandboxOnly.virtualItems.flatMap((item) =>
        item.kind === "host" ? [item.host.hostId] : [],
      ),
    ).toEqual(["first", "second"]);
    const withLocal = rowsFromRecords(records, [
      { hostId: "local", name: "Local" },
    ]);
    expect(present({ ...emptySearch, ...withLocal }).segmentToggleVisible).toBe(
      true,
    );
    expect(
      present({
        ...emptySearch,
        envHosts: manyComputers(2),
        stillLocalHosts: [],
      }).segmentToggleVisible,
    ).toBe(false);
  });

  it("hides Search hosts at 8 rows and restores focus after clearing at 9", () => {
    const eight = present({
      envHosts: manyComputers(8),
      stillLocalHosts: [],
      query: "",
      ownOnly: false,
      localOfflineShown: false,
    });
    expect(eight.searchVisible).toBe(false);
    renderPane(eight, {
      query: "",
      ownOnly: false,
      reveal: null,
      onQueryChange: () => undefined,
      onOwnOnlyChange: () => undefined,
      onShowLocalOffline: () => undefined,
    });
    expect(screen.queryByTestId("hosts-search-input")).toBeNull();
    cleanup();

    const onQueryChange = vi.fn();
    const nineHosts = manyComputers(9);
    const search = (query: string): ReactElement =>
      computerPane(nineHosts, query, null, onQueryChange);
    const view = render(search(""));
    const input = screen.getByRole("textbox", { name: "Search hosts" });
    fireEvent.change(input, { target: { value: "Computer h008" } });
    expect(onQueryChange).toHaveBeenCalledWith("Computer h008");

    view.rerender(search("Computer h008"));
    const clear = screen.getByRole("button", { name: "Clear search" });
    act(() => clear.focus());
    fireEvent.click(clear);
    expect(onQueryChange).toHaveBeenLastCalledWith("");
    view.rerender(search(""));
    expect(document.activeElement).toBe(input);
  });

  it("filters by name or short id and marks rows with own settings", () => {
    const built = rowsFromRecords(
      [
        record({ hostId: "aaaa1111", hostLabel: "Runner", overrideCount: 1 }),
        record({ hostId: "aaaa2222", hostLabel: "Runner", overrideCount: 0 }),
        ...manyComputers(7).map((host) =>
          record({
            hostId: host.hostId,
            hostLabel: host.name,
            overrideCount: 0,
          }),
        ),
      ],
      [],
    );
    const onOwnOnlyChange = vi.fn();
    const idle = present({
      envHosts: built.envHosts,
      stillLocalHosts: [],
      query: "",
      ownOnly: false,
      localOfflineShown: false,
    });
    expect(idle.ownCount).toBe(1);
    renderPane(idle, {
      query: "",
      ownOnly: false,
      reveal: null,
      onQueryChange: () => undefined,
      onOwnOnlyChange,
      onShowLocalOffline: () => undefined,
    });
    const ownRow = screen.getByText("Own settings").closest("button");
    expect(ownRow?.textContent).toMatch(/Online|Offline/);
    expect(screen.getByText("Own settings")).toBeTruthy();
    cleanup();

    const byShortId = present({
      envHosts: built.envHosts,
      stillLocalHosts: [],
      query: "2222",
      ownOnly: false,
      localOfflineShown: false,
    });
    expect(byShortId.filteredRows?.map((host) => host.hostId)).toEqual([
      "aaaa2222",
    ]);
    const missed = present({
      envHosts: built.envHosts,
      stillLocalHosts: [],
      query: "zzzz",
      ownOnly: false,
      localOfflineShown: false,
    });
    expect(missed.virtualItems.map((item) => item.kind)).toEqual(["empty"]);
  });

  it("keeps a duplicate short id outside the truncating name", () => {
    const built = rowsFromRecords(
      [
        record({ hostId: "aaaa1111", hostLabel: "Runner", overrideCount: 0 }),
        record({ hostId: "aaaa2222", hostLabel: "Runner", overrideCount: 0 }),
      ],
      [],
    );
    const runner = built.envHosts.find((host) => host.hostId === "aaaa1111");
    expect(runner?.isDuplicateName).toBe(true);
    expect(runner?.shortId).toBe("1111");
    renderPane(
      present({
        envHosts: built.envHosts,
        stillLocalHosts: [],
        query: "",
        ownOnly: false,
        localOfflineShown: false,
      }),
      {
        query: "",
        ownOnly: false,
        reveal: null,
        onQueryChange: () => undefined,
        onOwnOnlyChange: () => undefined,
        onShowLocalOffline: () => undefined,
      },
    );
    const name = screen.getByTestId("hosts-list-row-name-aaaa1111");
    const shortId = screen.getByTestId("hosts-list-row-short-id-aaaa1111");
    expect(name.textContent).toBe("Runner");
    expect(shortId.textContent).toBe("1111");
    expect(name.contains(shortId)).toBe(false);
  });

  it("groups computers that are still local and offers their offline rows", () => {
    const built = rowsFromRecords(
      [record({ hostId: "in-env", hostLabel: "Studio", overrideCount: 0 })],
      [{ hostId: "still-local", name: "Laptop" }],
    );
    expect(built.stillLocalHosts.map((host) => host.hostId)).toEqual([
      "still-local",
    ]);
    expect(built.stillLocalHosts[0]?.isOnline).toBe(false);
    const onShowLocalOffline = vi.fn();
    const hidden = present({
      envHosts: built.envHosts,
      stillLocalHosts: built.stillLocalHosts,
      query: "",
      ownOnly: false,
      localOfflineShown: false,
    });
    const heading = hidden.virtualItems.find(
      (item) => item.kind === "heading" && item.title === "Still local",
    );
    expect(heading?.kind === "heading" ? heading.countText : null).toBe("1");
    expect(
      hidden.virtualItems.some((item) => item.kind === "more-local-offline"),
    ).toBe(true);
    expect(
      hidden.virtualItems.some(
        (item) => item.kind === "host" && item.host.hostId === "still-local",
      ),
    ).toBe(false);
    renderPane(hidden, {
      query: "",
      ownOnly: false,
      reveal: null,
      onQueryChange: () => undefined,
      onOwnOnlyChange: () => undefined,
      onShowLocalOffline,
    });
    fireEvent.click(screen.getByTestId("hosts-more-local-offline"));
    expect(onShowLocalOffline).toHaveBeenCalledTimes(1);

    const shown = present({
      envHosts: built.envHosts,
      stillLocalHosts: built.stillLocalHosts,
      query: "",
      ownOnly: false,
      localOfflineShown: true,
    });
    expect(
      shown.virtualItems.some(
        (item) => item.kind === "host" && item.host.hostId === "still-local",
      ),
    ).toBe(true);
  });
});
