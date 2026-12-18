import { afterEach, describe, expect, it, vi } from "vitest";
import { useMemo, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import { altLabel, altSpokenLabel } from "@/lib/keybindings/platform";

function renderWithQuery(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function QueueHarness(props: {
  readonly save: () => Promise<boolean>;
  readonly selectHost: (hostId: string) => void;
  readonly readNextHostId: (hostId: string) => string | null;
  readonly registerAdvance: (advance: () => void) => () => void;
  readonly readCurrentHostId: () => string | null;
}): ReactNode {
  const navigation = useMemo<HostsListNavigation>(
    () => ({
      currentHostId: "host-a",
      readCurrentHostId: props.readCurrentHostId,
      readNextHostId: props.readNextHostId,
      hostLabel: (hostId) => hostId,
      selectHost: props.selectHost,
      registerAdvance: props.registerAdvance,
    }),
    [
      props.readCurrentHostId,
      props.readNextHostId,
      props.registerAdvance,
      props.selectHost,
    ],
  );
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <select aria-label="Unrelated choice">
        <option value="one">one</option>
      </select>
      <SaveAndNextButton
        hasField={() => true}
        disabled={false}
        save={props.save}
      />
    </HostsListNavigationContext.Provider>
  );
}

function computerRow(hostId: string): HostListRowItem {
  return {
    hostId,
    name: hostId,
    shortId: hostId.slice(0, 4),
    isDuplicateName: false,
    displayLabel: hostId,
    kind: "computer",
    isStillLocal: false,
    isThisMac: false,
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
    overrideEntries: [],
    hasDifferences: false,
  };
}

function presentation(count: number): HostsListPresentation {
  const envHosts: HostListRowItem[] = [];
  for (let index = 0; index < count; index += 1) {
    envHosts.push(computerRow(`h${String(index).padStart(3, "0")}`));
  }
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts,
    stillLocalHosts: [],
    query: "",
    differs: false,
    hostFilter: null,
    hostFilterLabel: null,
    stickHostId: null,
    summaryByHostId: new Map(),
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: false,
  });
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

function readScrollTop(parts: readonly unknown[]): number | null {
  const first = parts[0];
  if (typeof first === "object" && first !== null && "top" in first) {
    const top = first.top;
    return typeof top === "number" ? top : null;
  }
  const second = parts[1];
  return typeof second === "number" ? second : null;
}

function isScrollPane(element: HTMLElement): boolean {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll";
}

function elementExtent(element: HTMLElement, axis: "width" | "height"): number {
  if (axis === "width") {
    return 280;
  }
  return isScrollPane(element) ? 640 : 36;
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
      const height =
        this.getAttribute("data-testid") === "hosts-virtual-scroll" ? 640 : 36;
      return new DOMRect(0, 0, 280, height);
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

describe("Save and next queue", () => {
  afterEach(() => {
    cleanup();
  });

  it("stays on the host when the save returns false or throws", async () => {
    const selectHost = vi.fn();
    const save = vi.fn(() => Promise.resolve(false));
    const readNextHostId = vi.fn(() => "host-b");
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={selectHost}
        readNextHostId={readNextHostId}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByTestId("hosts-save-and-next"));
      return Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).not.toHaveBeenCalled();
    cleanup();

    const thrown = vi.fn(() => Promise.reject(new Error("network")));
    const selectAfterThrow = vi.fn();
    renderWithQuery(
      <QueueHarness
        save={thrown}
        selectHost={selectAfterThrow}
        readNextHostId={() => "host-b"}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByTestId("hosts-save-and-next"));
      return Promise.resolve();
    });
    expect(thrown).toHaveBeenCalledTimes(1);
    expect(selectAfterThrow).not.toHaveBeenCalled();
  });

  it("advances to the next host captured when the press started", async () => {
    const next = { id: "host-b" };
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn();
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={selectHost}
        readNextHostId={() => next.id}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByTestId("hosts-save-and-next"));
      return Promise.resolve();
    });
    next.id = "host-c";
    await act(() => {
      resolveSave(true);
      return Promise.resolve();
    });
    expect(selectHost).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledWith("host-b");
  });

  it("names the platform chord and presses through the registered advance", async () => {
    const registered: { current: (() => void) | null } = { current: null };
    const save = vi.fn(() => Promise.resolve(false));
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={() => undefined}
        readNextHostId={() => "host-b"}
        readCurrentHostId={() => "host-a"}
        registerAdvance={(advance) => {
          registered.current = advance;
          return () => {
            registered.current = null;
          };
        }}
      />,
    );
    const button = screen.getByTestId("hosts-save-and-next");
    expect(button.textContent).toContain(`${altLabel()}↓`);
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowDown");
    expect(button.getAttribute("aria-label")).toBe(
      `Save and next, host-b, ${altSpokenLabel()} Down`,
    );
    const select = screen.getByRole("combobox", { name: "Unrelated choice" });
    fireEvent.keyDown(select, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(document, { key: "ArrowDown", altKey: true });
    expect(save).not.toHaveBeenCalled();
    await act(() => {
      registered.current?.();
      return Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("asks the list virtualizer to scroll the next host into view", () => {
    const scrollTops: number[] = [];
    const restore = installVirtualLayout(scrollTops);
    const rows = presentation(80);
    const pane = (
      reveal: { readonly hostId: string; readonly at: number } | null,
    ) => (
      <HostsListPane
        presentation={rows}
        selectedHostId={null}
        query=""
        differs={false}
        listSegment="computers"
        canEdit
        reveal={reveal}
        onQueryChange={() => undefined}
        onToggleDiffers={() => undefined}
        onClearHostFilter={() => undefined}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={() => undefined}
        onOpenRemoveOffline={() => undefined}
      />
    );
    const view = render(pane(null));
    expect(screen.queryByTestId("hosts-list-row-h079")).toBeNull();
    view.rerender(pane({ hostId: "h079", at: 1 }));
    expect(scrollTops.some((top) => top >= 36 * 40)).toBe(true);
    expect(screen.getByTestId("hosts-list-row-h079")).toBeTruthy();
    expect(screen.queryByTestId("hosts-list-row-h000")).toBeNull();
    restore();
  });
});
