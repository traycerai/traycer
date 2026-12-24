import { use, useEffect, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import {
  holdList,
  listedProvider,
  PROVIDER,
  watchedHostClient,
  watchedScope,
  type HeldList,
} from "@/components/settings/panels/__tests__/held-provider-list";
import { LayoutSettingsPanel } from "@/components/settings/panels/layout-settings-panel";
import { ProviderUsageLimitsSection } from "@/components/settings/panels/provider-usage-limits-section";
import { Toaster } from "@/components/ui/sonner";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { createAppQueryClient } from "@/lib/query-client";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  getSystemTabModalApi,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/**
 * Providers' "Open Layout" link, followed for real: a provider hidden in Layout
 * greys its limits and offers the link, and the row it lands on is drawn only
 * once the watched host has listed its providers. The host boundary is the
 * reply this suite holds back.
 */
const watched = vi.hoisted<{
  scope: HostScope | null;
  hasExplicitPick: boolean;
}>(() => ({ scope: null, hasExplicitPick: true }));

vi.mock("@/hooks/host-scope/use-watch-host-scope", () => ({
  useWatchHostScope: () => {
    if (watched.scope === null) throw new Error("watched scope is not set");
    return { scope: watched.scope, hasExplicitPick: watched.hasExplicitPick };
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
let held: HeldList;

/** The app's own host, which a surface that follows it reads through. */
function FollowedHost(props: { readonly children: ReactNode }): ReactNode {
  const binding = use(HostRuntimeContext);
  if (binding === null) throw new Error("no host runtime");
  return (
    <HostRuntimeContext.Provider
      value={{ ...binding, hostClient: client, hostId: "host-a" }}
    >
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

/** Settings as its surface draws it: one section in the surface's pane. */
function Settings(props: { readonly first: SettingsSectionId }): ReactNode {
  const [section, setSection] = useState<SettingsSectionId>(props.first);
  useEffect(() => {
    publishSettingsSurface(setSection);
    return () => setSystemTabModalApi(null);
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>
        <FollowedHost>
          <SettingsPane section={section}>
            {section === "layout" ? (
              <LayoutSettingsPanel />
            ) : (
              <ProviderUsageLimitsSection providerId={PROVIDER} />
            )}
          </SettingsPane>
        </FollowedHost>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
}

function usageRow(): HTMLElement {
  const node = document.querySelector('[data-region-section="usageLimits"]');
  if (!(node instanceof HTMLElement)) throw new Error("no usage limits row");
  return node;
}

function providerRow(): Element | null {
  return usageRow().querySelector(`[data-sortable-id="${PROVIDER}"]`);
}

function litRows(): ReadonlyArray<Element> {
  return [...document.querySelectorAll("[data-settings-anchor-flash]")];
}

function clickOpenLayout(): void {
  fireEvent.click(screen.getByRole("button", { name: "Open Layout" }));
}

function expectStillWaiting(): void {
  expect(
    screen
      .getByRole("tab", { name: /^Usage and resources/ })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(litRows()).toEqual([]);
  expect(useSettingsSearchStore.getState().pendingReveal?.place).toEqual({
    kind: "region-row",
    regionId: "usageLimits",
    row: PROVIDER,
  });
}

async function expectLandedOnShow(): Promise<void> {
  await waitFor(() => {
    expect(litRows()).toEqual([usageRow()]);
  });
  expect(usageRow().querySelector("[data-region-show]")).toBe(
    document.activeElement,
  );
  expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
}

function listReadStatus(): string | undefined {
  return queryClient
    .getQueryCache()
    .getAll()
    .find((query) => JSON.stringify(query.queryKey).includes("providers.list"))
    ?.state.status;
}

beforeEach(() => {
  queryClient = createAppQueryClient();
  held = holdList();
  client = watchedHostClient(queryClient, () => held.promise);
  watched.scope = watchedScope("ready", client);
  watched.hasExplicitPick = true;
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    arrangement: { ...DEFAULT_ARRANGEMENT, hiddenProviders: [PROVIDER] },
  });
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: function checkVisibility(this: Element): boolean {
      return this.closest("[hidden]") === null;
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  watched.scope = null;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsSearchStore.setState({
    query: "",
    pendingReveal: null,
    handoffPending: false,
  });
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
});

describe("an Open Layout link that waits for the watched host", () => {
  it("lands on that provider's row once the list names it", async () => {
    render(<Settings first="providers" />);
    clickOpenLayout();
    expectStillWaiting();

    held.release([listedProvider()]);

    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });

  it("lands on the Usage limits Show switch when the list has no such provider", async () => {
    render(<Settings first="providers" />);
    clickOpenLayout();
    expectStillWaiting();

    held.release([]);

    await expectLandedOnShow();
    expect(providerRow()).toBeNull();
  });

  it("lands on the Usage limits Show switch when the list fails", async () => {
    render(<Settings first="providers" />);
    clickOpenLayout();
    expectStillWaiting();

    held.reject(new Error("providers.list failed"));

    await expectLandedOnShow();
  });

  // A picked host that is not ready mounts no provider read at all; the host
  // the app follows keeps its read mounted, and pending, while it is away.
  it.each([
    { host: "a picked host", hasExplicitPick: true },
    { host: "the host the app follows", hasExplicitPick: false },
  ])(
    "lands on the Usage limits Show switch when $host cannot be reached",
    async ({ hasExplicitPick }) => {
      watched.hasExplicitPick = hasExplicitPick;
      watched.scope = watchedScope("connecting", null);
      const view = render(<Settings first="providers" />);
      clickOpenLayout();
      expectStillWaiting();

      watched.scope = watchedScope("unreachable", null);
      view.rerender(<Settings first="providers" />);

      await expectLandedOnShow();
    },
  );

  it("lands nothing when another area is picked while the list is still out", async () => {
    const user = userEvent.setup();
    render(<Settings first="providers" />);
    clickOpenLayout();
    expectStillWaiting();

    await user.click(screen.getByRole("tab", { name: /^Composer/ }));
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    held.release([listedProvider()]);
    await waitFor(() => {
      expect(providerRow()).not.toBeNull();
    });

    expect(litRows()).toEqual([]);
    expect(
      screen
        .getByRole("tab", { name: /^Composer/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("drops the wait when Settings closes, so the next open lands nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const view = render(<Settings first="providers" />);
    clickOpenLayout();
    expectStillWaiting();

    view.unmount();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    vi.useRealTimers();
    held.release([listedProvider()]);
    render(<Settings first="layout" />);

    await waitFor(() => {
      expect(providerRow()).not.toBeNull();
    });
    expect(litRows()).toEqual([]);
    expect(
      screen
        .getByRole("tab", { name: /^Presets/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });
});

describe("an Open Layout link while the page still draws a cached list", () => {
  /** The followed host's list, read once and drawn from then on. */
  async function renderWithCachedList() {
    watched.hasExplicitPick = false;
    const view = render(<Settings first="providers" />);
    held.release([listedProvider()]);
    await waitFor(() => {
      expect(listReadStatus()).toBe("success");
    });
    return view;
  }

  it("lands on the provider's row while the last read stands", async () => {
    await renderWithCachedList();

    clickOpenLayout();

    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
  });

  it("lands on the Usage limits Show switch once a refetch has failed, and still draws the list", async () => {
    await renderWithCachedList();
    held = holdList();
    held.reject(new Error("providers.list failed"));
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(listReadStatus()).toBe("error");

    clickOpenLayout();

    await expectLandedOnShow();
    expect(providerRow()).not.toBeNull();
  });

  it("lands on the Usage limits Show switch once the followed host is out of reach, and still draws the list", async () => {
    const view = await renderWithCachedList();
    watched.scope = watchedScope("unreachable", null);
    view.rerender(<Settings first="providers" />);

    clickOpenLayout();

    await expectLandedOnShow();
    expect(providerRow()).not.toBeNull();
  });
});

describe("a preset toast that outlives the Layout page it was raised on", () => {
  it("leaves a newer landing alone when its View changes is pressed", async () => {
    render(
      <>
        <Toaster />
        <Settings first="layout" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Compact/ }));
    const toast = await waitFor(() => {
      const node = document.querySelector("[data-sonner-toast]");
      if (!(node instanceof HTMLElement)) throw new Error("no toast");
      return node;
    });
    act(() => {
      getSystemTabModalApi()?.setSection("providers");
    });
    clickOpenLayout();
    expectStillWaiting();

    fireEvent.click(
      within(toast).getByRole("button", { name: "View changes" }),
    );
    expectStillWaiting();

    held.release([listedProvider()]);
    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
  });
});
