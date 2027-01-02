import type {
  SandboxCostsFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
  refusal,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import {
  fatalDoorRefusal,
  signInForUnaryTest,
  unaryDoorHarness,
} from "@/lib/__tests__/fixtures/unary-door-harness";
import { onHostDoorRetry } from "@/lib/host/host-door-retry";
import { appHostDoorObserver } from "@/lib/host/host-door-observer";
import { toast } from "sonner";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { isDoorCoverDrawn } from "@/stores/host/drawn-door-cover-store";

import { sandboxReplyProbe } from "@/hooks/sandboxes/__tests__/sandbox-list-reply";
import {
  clearBrowserGuestTilePlacement,
  markBrowserGuestTile,
  setBrowserGuestTilePlacement,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";

const HOST_ID = "host-sbx-1";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  useRealList: false,
  entry: null as RemoteHostDirectoryEntry | null,
  // `undefined` is a list that has not answered; `null` the suite's older
  // "no list" stand-in, which the frame reads the same way as no row.
  list: null as { sandboxes: readonly SandboxSummary[] } | null | undefined,
  listError: false,
  listFetching: false,
  listRefetch: vi.fn(),
  useRealCosts: false,
  costs: null as { sandboxes: readonly SandboxCost[] } | null,
  entryReads: vi.fn(),
  appStorefront: null as IAppStorefrontHost | null,
}));

vi.mock("sonner", () => {
  const base = vi.fn();
  return {
    toast: Object.assign(base, { error: vi.fn(), success: vi.fn() }),
  };
});

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-sbx-1",
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => {
    mocks.entryReads();
    return mocks.entry;
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: (...args: Parameters<typeof actual.useSandboxList>) =>
      mocks.useRealList
        ? actual.useSandboxList(...args)
        : {
            data: mocks.list,
            isError: mocks.listError,
            isFetching: mocks.listFetching,
            refetch: mocks.listRefetch,
          },
    useSandboxRow: (
      field: "hostId" | "id",
      id: string | null,
      active: boolean,
    ) => {
      if (mocks.useRealList) return actual.useSandboxRow(field, id, active);
      return active && id !== null
        ? mocks.list?.sandboxes.find((row) => row[field] === id)
        : undefined;
    },
    useSandboxListAnswered: () =>
      mocks.useRealList
        ? actual.useSandboxListAnswered()
        : {
            data: mocks.list === undefined ? undefined : true,
            isError: mocks.listError,
            isFetching: mocks.listFetching,
            refetch: mocks.listRefetch,
          },
    useSandboxRows: () =>
      mocks.useRealList
        ? actual.useSandboxRows()
        : {
            data:
              mocks.list === undefined
                ? undefined
                : (mocks.list?.sandboxes ?? null),
          },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-costs-query")
    >();
  return {
    ...actual,
    useSandboxCosts: () =>
      mocks.useRealCosts ? actual.useSandboxCosts() : { data: mocks.costs },
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    refreshHostFleet: vi.fn(),
    signInUrl: "https://billing.test",
  }),
  useRunnerHostOrNull: () => ({ appStorefront: mocks.appStorefront }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
// These harnesses replace the whole host runtime, so there is no session cache
// or auth service for the hold to join; its own rows run the real runtime.
vi.mock("@/hooks/host/use-hold-nobody-signed-in-session", () => ({
  useHoldNobodySignedInSession: () => undefined,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));

import { sandboxFrozenLine } from "@/components/hosts/sandbox-card-model";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { useSandboxWakeForOpenedTile } from "@/hooks/sandboxes/use-sandbox-wake-on-tile-open";
import { sandboxFrozenClock } from "@/lib/sandboxes/sandbox-row-lines";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { hostSandboxStateWord } from "@traycer/protocol/host/host-status";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

function registryItem(kind: "personal" | "sandbox"): HostListItem {
  return {
    hostId: HOST_ID,
    displayName: "build-box",
    platform: "linux",
    kind,
    publicKey: "pk-1",
    createdAt: "2026-10-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-10-09T00:00:00.000Z",
    },
    updatePolicy: "manual",
  };
}

function setSandboxEntry(
  state: HostSandboxState | null,
  frozen: boolean,
): void {
  mocks.entry = hostListItemToDirectoryEntry(
    {
      ...registryItem("sandbox"),
      sandboxState: state,
      sandboxFrozen: frozen,
      profile: "agent",
    },
    "wss://relay.example.test",
  );
  mocks.list = {
    sandboxes: [
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        frozen,
        // A state the registry has not reported leaves the fixture's own.
        ...(state === null ? {} : { state }),
      }),
    ],
  };
}

/** A mutation pending under `mutationKey`, started by its button. */
function InFlight(props: {
  readonly mutationKey: readonly string[];
  readonly testId: string;
}): ReactNode {
  const run = useMutation({
    mutationKey: props.mutationKey,
    mutationFn: () => new Promise<void>(() => undefined),
  });
  return (
    <button
      type="button"
      data-testid={props.testId}
      data-pending={run.isPending ? "true" : "false"}
      onClick={() => run.mutate()}
    >
      {props.testId}
    </button>
  );
}

/** A tab-open wake in flight for the host, as `useSandboxWakeForOpenedTile` runs it. */
function wakeInFlight(): ReactNode {
  return (
    <InFlight
      mutationKey={sandboxMutationKeys.wake(HOST_ID)}
      testId="start-wake"
    />
  );
}

function renderFrame(inFlight: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  // A fresh element per call: the directory and list hooks are mocked, so an
  // identical element would let React skip the render that reads them again.
  const tree = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {inFlight}
      <SandboxTileStateFrame staysOpen={false}>
        <textarea data-testid="tile-body" />
      </SandboxTileStateFrame>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    ...view,
    queryClient,
    rerenderFrame: () => view.rerender(tree()),
  };
}

function renderClosedFrame(withWake: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const tree = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {withWake ? wakeInFlight() : null}
      <SandboxTileStateFrame staysOpen={false}>
        <p data-testid="tile-closed-message">
          This sandbox is permanently closed.
        </p>
        <button type="button" data-testid="tile-close-tab">
          Close tab
        </button>
      </SandboxTileStateFrame>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, rerenderFrame: () => view.rerender(tree()) };
}

/** A chat tile's frame: its own resolver and composer footer own its lifecycle. */
function renderChatFrame() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SandboxTileStateFrame staysOpen>
        <textarea data-testid="tile-body" />
      </SandboxTileStateFrame>
    </QueryClientProvider>,
  );
}

function bodyWrapper(): HTMLElement {
  const wrapper = screen.getByTestId("tile-body").parentElement;
  if (wrapper === null) throw new Error("the tile body has no wrapper");
  return wrapper;
}

function frozenOnThePersonsOwnSandbox(): void {
  if (mocks.entry === null) throw new Error("expected a sandbox row");
  mocks.entry = { ...mocks.entry, owner: { kind: "user", id: "u1" } };
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => (hostId === HOST_ID ? mocks.entry : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

function overlayParagraph(
  overlay: HTMLElement,
  index: number,
): HTMLParagraphElement {
  const paragraphs = overlay.querySelectorAll("p");
  if (index < 0 || index >= paragraphs.length) {
    throw new Error("expected an overlay paragraph");
  }
  return paragraphs[index];
}

/**
 * The real cost query against a cost route that answers `first` once, then a
 * frozen row with an amount.
 */
function costsThatThenFreeze(first: SandboxCost) {
  mocks.useRealCosts = true;
  const answer = (cost: SandboxCost): SandboxCostsFetchResult => ({
    kind: "ok",
    costs: {
      sandboxes: [cost],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    },
  });
  const getSandboxCosts = vi
    .fn<() => Promise<SandboxCostsFetchResult>>()
    .mockResolvedValueOnce(answer(first))
    .mockResolvedValue(
      answer(sandboxCostFixture({ keptFilesMillicredits: 1_221 })),
    );
  if (mocks.binding === null) throw new Error("expected a binding");
  return Object.assign(mocks.binding.auth, { getSandboxCosts });
}

beforeEach(() => {
  mocks.binding = createFakeSandboxBinding();
  mocks.useRealList = false;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
  vi.mocked(toastFromAuthError).mockClear();
  mocks.entry = null;
  mocks.list = null;
  mocks.listError = false;
  mocks.listFetching = false;
  mocks.useRealCosts = false;
  mocks.costs = null;
  mocks.entryReads.mockClear();
  clearSandboxPageRequest();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
});
afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  resetHostDirectoryRows();
});

describe("<SandboxTileStateFrame /> around a chat tile", () => {
  it.each([
    ["suspended", false],
    ["stopped", false],
    ["released", false],
    ["suspended", true],
    ["awake", true],
  ] as const)(
    "never overlays or inerts a chat's body on a %s sandbox (frozen: %s)",
    (state, frozen) => {
      setSandboxEntry(state, frozen);
      renderChatFrame();

      expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
      expect(
        screen.getByTestId("tile-body").parentElement?.hasAttribute("inert"),
      ).toBe(false);
    },
  );
});

describe("<SandboxTileStateFrame />", () => {
  it.each(["ordinary computer", "runtime chat", "sandbox"] as const)(
    "keeps the %s frame quiet through an equal list reply",
    async (kind) => {
      if (kind === "ordinary computer") {
        mocks.entry = hostListItemToDirectoryEntry(
          registryItem("personal"),
          "wss://relay.example.test",
        );
      } else {
        setSandboxEntry("suspended", false);
      }
      mocks.useRealList = true;
      if (!mocks.binding) throw new Error("missing sandbox binding");
      const row = sandboxSummaryFixture({
        hostId: HOST_ID,
        state: "suspended",
      });
      const probe = sandboxReplyProbe(mocks.binding.auth.listSandboxes, [row]);
      render(
        <QueryClientProvider client={new QueryClient()}>
          {probe.measure(
            <SandboxTileStateFrame staysOpen={kind === "runtime chat"}>
              <textarea data-testid="tile-body" />
            </SandboxTileStateFrame>,
          )}
        </QueryClientProvider>,
      );
      const body = screen.getByTestId("tile-body");
      await probe.equalReply();
      if (kind !== "sandbox") {
        expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
        return;
      }
      expect(
        screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
      ).toBe("asleep");
      await probe.changeRows([]);
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
      await probe.changeRows([row]);
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      expect(screen.getByTestId("tile-body")).toBe(body);
    },
  );

  it("tells the shortfall as nobody's own and offers no top-up while the row names no owner", async () => {
    setSandboxEntry("suspended", false);
    installHostDirectoryRows([sandboxHostEntryWithoutOwner(HOST_ID)]);
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 210,
      creditSource: "personal",
    });
    renderFrame(null);
    fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't resume build-box · not enough credits to wake this sandbox for an hour.",
    );
    expect(alert.textContent).not.toContain("$0.21");
    expect(
      within(alert).queryByRole("button", { name: "Add credits ↗" }),
    ).toBeNull();
  });

  it.each<{
    label: string;
    failure: SandboxLifecycleVerbFetchResult;
    ownerKnown: boolean;
  }>([
    {
      label: "credits",
      failure: {
        ...refusal(402, "insufficient_credit"),
        shortfallMc: 210,
        creditSource: "personal",
      },
      ownerKnown: true,
    },
    { label: "bearer", failure: { kind: "unauthorized" }, ownerKnown: false },
    {
      label: "network",
      failure: { kind: "network-error", detail: "unreachable" },
      ownerKnown: false,
    },
  ])(
    "keeps a visible named $label wake failure with remedies on the tile",
    async ({ failure, label, ownerKnown }) => {
      setSandboxEntry("suspended", false);
      if (ownerKnown)
        installHostDirectoryRows([sandboxHostEntry(HOST_ID, null)]);
      mocks.binding?.auth.runSandboxVerb.mockResolvedValue(failure);
      renderFrame(null);
      fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Couldn't resume build-box");
      expect(
        within(alert).getByRole("button", { name: "Retry" }),
      ).toBeDefined();
      const details = within(alert).getByRole("button", { name: "Details" });
      if (label === "credits") {
        expect(alert.textContent).toContain("$0.21");
        expect(
          within(alert).getByRole("button", { name: "Add credits ↗" }),
        ).toBeDefined();
      }
      fireEvent.click(details);
      expect(useSandboxPageRequestStore.getState().request).toEqual({
        sandboxId: "sbx_1",
        created: null,
        returnTo: null,
      });
      expect(toastFromAuthError).not.toHaveBeenCalled();
    },
  );

  it("returns the tile untouched, reading no directory, when there is no host runtime above it", () => {
    setSandboxEntry("suspended", false);
    mocks.binding = null;
    const { container } = renderFrame(null);

    expect(screen.getByTestId("tile-body")).toBeDefined();
    expect(container.querySelector("[data-sandbox-tile-state]")).toBeNull();
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    expect(mocks.entryReads).not.toHaveBeenCalled();
  });

  it("frames a personal host's tile live, with no overlay and a body that is not inert", () => {
    mocks.entry = hostListItemToDirectoryEntry(
      registryItem("personal"),
      "wss://relay.example.test",
    );
    const { container } = renderFrame(null);
    expect(
      container
        .querySelector("[data-sandbox-tile-state]")
        ?.getAttribute("data-sandbox-tile-state"),
    ).toBe("live");
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    expect(screen.getByTestId("tile-body")).toBeDefined();
  });

  it("frames the tile live, with no overlay, while the directory has not answered for its host", () => {
    mocks.entry = null;
    const { container } = renderFrame(null);
    expect(
      container
        .querySelector("[data-sandbox-tile-state]")
        ?.getAttribute("data-sandbox-tile-state"),
    ).toBe("live");
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    expect(screen.getByTestId("tile-body")).toBeDefined();
  });

  describe("the body survives the directory's first answer", () => {
    function answerWith(kind: "personal" | "awake" | "suspended"): void {
      if (kind === "personal") {
        mocks.entry = hostListItemToDirectoryEntry(
          registryItem("personal"),
          "wss://relay.example.test",
        );
        return;
      }
      setSandboxEntry(kind, false);
    }

    it("keeps the same body node when the entry goes from unanswered to a personal host", () => {
      mocks.entry = null;
      const { rerenderFrame } = renderFrame(null);
      const body = screen.getByTestId("tile-body");

      answerWith("personal");
      rerenderFrame();

      expect(screen.getByTestId("tile-body")).toBe(body);
      expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    });

    it("keeps the same body node when the entry goes from unanswered to an awake sandbox", () => {
      mocks.entry = null;
      const { rerenderFrame } = renderFrame(null);
      const body = screen.getByTestId("tile-body");

      answerWith("awake");
      rerenderFrame();

      expect(screen.getByTestId("tile-body")).toBe(body);
      expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
      expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    });

    it("keeps the same body node, now inert under the overlay, when the entry goes from unanswered to a suspended sandbox", () => {
      mocks.entry = null;
      const { rerenderFrame } = renderFrame(null);
      const body = screen.getByTestId("tile-body");
      expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();

      answerWith("suspended");
      rerenderFrame();

      expect(screen.getByTestId("tile-body")).toBe(body);
      expect(screen.getByTestId("sandbox-tile-overlay")).toBeDefined();
      expect(body.closest("[inert]")).not.toBeNull();
    });
  });

  it("wraps an awake sandbox's tile live: no overlay and the body is not inert", () => {
    setSandboxEntry("awake", false);
    const { container } = renderFrame(null);
    expect(
      container
        .querySelector("[data-sandbox-tile-state]")
        ?.getAttribute("data-sandbox-tile-state"),
    ).toBe("live");
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
  });

  it("shows no overlay for the states the tile already renders itself", () => {
    for (const state of [
      "creating",
      "failed",
      "destroying",
      "destroyed",
    ] as const) {
      setSandboxEntry(state, false);
      renderFrame(null);
      expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
      expect(bodyWrapper().hasAttribute("inert")).toBe(false);
      cleanup();
    }
  });

  it("overlays a released sandbox with Not running and Start", () => {
    setSandboxEntry("released", false);
    renderFrame(null);

    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.getAttribute("data-kind")).toBe("asleep");
    expect(overlay.textContent).toContain("Not running");
    expect(screen.getByTestId("sandbox-tile-overlay-wake").textContent).toBe(
      "Start",
    );
  });

  it("overlays a suspended sandbox with its copy and Resume, and makes the body inert", () => {
    setSandboxEntry("suspended", false);
    renderFrame(null);

    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.getAttribute("data-kind")).toBe("asleep");
    expect(overlay.textContent).toContain(
      "Suspended, resumes on your next action",
    );
    expect(screen.getByTestId("sandbox-tile-overlay-wake").textContent).toBe(
      "Resume",
    );
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);
  });

  it("overlays a stopped sandbox with Stopped and Start", () => {
    setSandboxEntry("stopped", false);
    renderFrame(null);
    expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
      "Stopped",
    );
    expect(screen.getByTestId("sandbox-tile-overlay-wake").textContent).toBe(
      "Start",
    );
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);
  });

  it("says Resuming or Starting with a spinner and no button while it comes back", () => {
    for (const [state, word] of [
      ["resuming", "Resuming"],
      ["starting", "Starting"],
    ] as const) {
      setSandboxEntry(state, false);
      renderFrame(null);
      const overlay = screen.getByTestId("sandbox-tile-overlay");
      expect(overlay.getAttribute("data-kind")).toBe("moving");
      expect(overlay.textContent).toContain(word);
      expect(screen.getByTestId("sandbox-tile-overlay-spinner")).toBeDefined();
      expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
      expect(bodyWrapper().hasAttribute("inert")).toBe(true);
      cleanup();
    }
  });

  it.each([
    ["suspended", false, "Suspended"],
    ["stopped", false, "Stopped"],
    ["suspended", true, "Suspended"],
    ["stopped", true, "Stopped"],
    ["resuming", false, "Resuming"],
    ["starting", false, "Starting"],
  ] as const)(
    "keeps closed terminal content mounted, invisible and inert during %s (frozen=%s)",
    (state, frozen, lifecycleWord) => {
      setSandboxEntry(state, frozen);
      const { rerenderFrame } = renderClosedFrame(false);
      const message = screen.getByTestId("tile-closed-message");
      const closeTab = screen.getByTestId("tile-close-tab");
      expect(message.closest(".invisible")).not.toBeNull();
      expect(message.closest("[aria-hidden='true']")).not.toBeNull();
      expect(message.closest("[inert]")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Close tab" })).toBeNull();
      expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
        lifecycleWord,
      );
      expect(
        screen.getByTestId("sandbox-tile-overlay").textContent,
      ).not.toContain("permanently closed");

      setSandboxEntry("awake", false);
      rerenderFrame();
      expect(screen.getByTestId("tile-closed-message")).toBe(message);
      expect(message.closest(".invisible")).toBeNull();
      expect(message.closest("[aria-hidden='true']")).toBeNull();
      expect(message.closest("[inert]")).toBeNull();
      expect(screen.getByRole("button", { name: "Close tab" })).toBe(closeTab);
    },
  );

  it("explains a lost seat on the frozen tile without blaming the balance", () => {
    setSandboxEntry("suspended", true);
    frozenOnThePersonsOwnSandbox();
    mocks.list = {
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx_1",
          hostId: HOST_ID,
          state: "suspended",
          frozen: true,
          frozenAt: 1,
          payerTeamId: "former",
        }),
      ],
    };
    renderFrame(null);
    const text = screen.getByTestId("sandbox-tile-overlay").textContent;
    expect(text).toContain("The team no longer pays");
    expect(text).not.toMatch(/out of credits|credits ran out/i);
  });

  it.each(BUYING_CASES)(
    "words a frozen sandbox by what may be said of buying on $name",
    (buyingCase) => {
      onTestFinished(() => {
        leaveBuyingCase();
        mocks.appStorefront = null;
      });
      mocks.appStorefront = enterBuyingCase(buyingCase);
      setSandboxEntry("suspended", true);
      frozenOnThePersonsOwnSandbox();

      renderFrame(null);

      const overlay = screen.getByTestId("sandbox-tile-overlay");
      expect(overlayParagraph(overlay, 0).textContent).toBe(
        {
          link: "Suspended · Out of credits. Top up to resume.",
          words:
            "Suspended · Out of credits. You can add credit on our website.",
          nothing: "Suspended · Out of credits.",
        }[buyingCase.offer],
      );
    },
  );

  it("overlays a frozen sandbox with the frozen line and its destroy date, and offers no wake", () => {
    const frozenAt = new Date(2026, 9, 9, 12).getTime();
    setSandboxEntry("suspended", true);
    frozenOnThePersonsOwnSandbox();
    mocks.list = {
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx_1",
          hostId: HOST_ID,
          state: "suspended",
          frozen: true,
          frozenAt,
        }),
      ],
    };
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.getAttribute("data-kind")).toBe("frozen");
    expect(overlayParagraph(overlay, 0).textContent).toBe(
      `${hostSandboxStateWord("suspended")} · ${sandboxFrozenLine(null, "link")}`,
    );
    const clock = sandboxFrozenClock(frozenAt);
    if (clock === null) throw new Error("expected a removal clock");
    expect(overlayParagraph(overlay, 1).textContent).toBe(clock);
    expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);
  });

  it("frames a frozen row without a destroy date when the server sent no frozenAt", () => {
    setSandboxEntry("stopped", true);
    frozenOnThePersonsOwnSandbox();
    renderFrame(null);
    const overlay = screen.getByTestId("sandbox-tile-overlay");
    expect(overlay.textContent).toBe(
      `${hostSandboxStateWord("stopped")} · ${sandboxFrozenLine(null, "link")}`,
    );
    expect(overlay.querySelectorAll("p")).toHaveLength(1);
  });

  it.each([
    ["with its removal date", new Date(2026, 9, 9, 12).getTime()],
    ["with no removal date", null],
  ])(
    "names a frozen sandbox's kept files under its cause, %s",
    (_label, frozenAt) => {
      setSandboxEntry("suspended", true);
      frozenOnThePersonsOwnSandbox();
      mocks.list = {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            hostId: HOST_ID,
            state: "suspended",
            frozen: true,
            frozenAt,
          }),
        ],
      };
      mocks.costs = {
        sandboxes: [
          sandboxCostFixture({
            sandboxId: "sbx_other",
            keptFilesMillicredits: 9_000,
          }),
          sandboxCostFixture({ keptFilesMillicredits: 1_221 }),
        ],
      };
      renderFrame(null);

      expect(
        Array.from(
          screen.getByTestId("sandbox-tile-overlay").querySelectorAll("p"),
          (paragraph) => paragraph.textContent,
        ),
      ).toEqual([
        `${hostSandboxStateWord("suspended")} · ${sandboxFrozenLine(null, "link")}`,
        "Kept files $1.23.",
        ...(frozenAt === null ? [] : [sandboxFrozenClock(frozenAt)]),
      ]);
    },
  );

  it("names no kept files when only another sandbox's cost has an amount", () => {
    setSandboxEntry("stopped", true);
    frozenOnThePersonsOwnSandbox();
    mocks.costs = {
      sandboxes: [
        sandboxCostFixture({
          sandboxId: "sbx_other",
          keptFilesMillicredits: 9_000,
        }),
        sandboxCostFixture({ state: "stopped" }),
      ],
    };
    renderFrame(null);

    expect(screen.getByTestId("sandbox-tile-overlay").textContent).toBe(
      `${hostSandboxStateWord("stopped")} · ${sandboxFrozenLine(null, "link")}`,
    );
  });

  it("refetches the cost list when a sandbox freezes under its asleep overlay, and names the kept files", async () => {
    const auth = costsThatThenFreeze(sandboxCostFixture({ frozen: false }));
    setSandboxEntry("suspended", false);
    const { queryClient, rerenderFrame } = renderFrame(null);
    await waitFor(() =>
      expect(
        queryClient.getQueryData(sandboxQueryKeys.costs(auth, "u1")),
      ).toBeDefined(),
    );
    expect(
      screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
    ).toBe("asleep");

    setSandboxEntry("suspended", true);
    rerenderFrame();

    expect(
      (await screen.findByTestId("sandbox-tile-overlay-kept-files"))
        .textContent,
    ).toBe("Kept files $1.23.");
  });

  it("refetches a cost list read before the freeze when the overlay first mounts on a frozen sandbox", async () => {
    const auth = costsThatThenFreeze(
      sandboxCostFixture({ state: "awake", frozen: false }),
    );
    setSandboxEntry("awake", false);
    const { queryClient, rerenderFrame } = renderFrame(null);
    // The app's own freshness window, so mounting the overlay refetches nothing.
    queryClient.setDefaultOptions({ queries: { staleTime: 60_000 } });
    // The list was read once, by a surface that has since closed.
    const reader = renderHook(() => useSandboxCosts(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(reader.result.current.data).toBeDefined());
    reader.unmount();
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
    expect(auth.getSandboxCosts).toHaveBeenCalledTimes(1);

    setSandboxEntry("suspended", true);
    rerenderFrame();

    expect(
      (await screen.findByTestId("sandbox-tile-overlay-kept-files"))
        .textContent,
    ).toBe("Kept files $1.23.");
  });

  it("puts the body out of the tab order and Resume in it: Tab can reach Resume, not the terminal", () => {
    setSandboxEntry("suspended", false);
    renderFrame(null);

    const body = screen.getByTestId("tile-body");
    expect(body.closest("[inert]")).not.toBeNull();

    const resume = screen.getByTestId("sandbox-tile-overlay-wake");
    expect(resume.closest("[inert]")).toBeNull();
    resume.focus();
    expect(document.activeElement).toBe(resume);
  });

  it("wakes the sandbox through the control plane when Resume is pressed", async () => {
    setSandboxEntry("suspended", false);
    renderFrame(null);
    fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));
    await waitFor(() => {
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledWith(
        "sbx_1",
        "resume",
        { gesture: null, answerOnceRecorded: true },
        expect.any(Number),
      );
    });
  });

  it("shows and cancels a confirmed capacity wait after reload despite a stale awake directory row", async () => {
    const operationId = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
    setSandboxEntry("awake", false);
    mocks.useRealList = true;
    const response = {
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx_1",
          hostId: HOST_ID,
          state: "starting",
          capacityWait: { operationId, since: 1_791_000_020_000 },
          wakeOperationId: operationId,
          capacityWaitSupported: true,
        }),
      ],
    };
    const binding = mocks.binding;
    if (binding === null) throw new Error("sandbox binding is missing");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.listSandboxes.mockResolvedValue({ kind: "ok", response });

    const first = renderFrame(null);
    await screen.findByText("Waiting for room");
    first.unmount();
    renderFrame(null);

    expect(await screen.findByText("Waiting for room")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
        "sbx_1",
        operationId,
      ),
    );
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("keeps tile Resume pending from directory facts despite an awake list row", async () => {
    setSandboxEntry("suspended", false);
    mocks.useRealList = true;
    const binding = mocks.binding;
    if (binding === null) throw new Error("sandbox binding is missing");
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        response: {
          sandboxes: [
            sandboxSummaryFixture({
              id: "sbx_1",
              hostId: HOST_ID,
              state: "awake",
            }),
          ],
        },
      }),
    );
    let finishResume: (value: SandboxLifecycleVerbFetchResult) => void = () =>
      undefined;
    mocks.binding?.auth.runSandboxVerb.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishResume = resolve;
        }),
    );
    const { rerenderFrame } = renderFrame(null);
    await waitFor(() =>
      expect(mocks.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(screen.getByTestId("sandbox-tile-overlay-wake")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("sandbox-tile-overlay-wake"));
    await waitFor(() =>
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );

    rerenderFrame();
    const wake = screen.getByTestId("sandbox-tile-overlay-wake");
    expect((wake as HTMLButtonElement).disabled).toBe(true);
    expect(wake.querySelector('[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(wake);
    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    setSandboxEntry("awake", false);
    rerenderFrame();
    await waitFor(() =>
      expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull(),
    );
    setSandboxEntry("suspended", false);
    rerenderFrame();
    const wakeAgain = screen.getByTestId("sandbox-tile-overlay-wake");
    expect((wakeAgain as HTMLButtonElement).disabled).toBe(true);
    expect(wakeAgain.querySelector('[aria-hidden="true"]')).not.toBeNull();
    mocks.binding?.auth.runSandboxVerb.mockResolvedValueOnce({
      kind: "ok",
      settled: true,
      state: "awake",
    });
    act(() => {
      finishResume({ kind: "network-error", detail: "resume reply failed" });
    });
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("resume");
    fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
  });

  it("offers no button while the control plane's row for this host has not answered", () => {
    setSandboxEntry("suspended", false);
    mocks.list = null;
    renderFrame(null);
    expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
      "Suspended",
    );
    expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
  });

  it("swaps Resume for Resuming (and Start for Starting) while the tab-open wake is in flight", async () => {
    setSandboxEntry("suspended", false);
    renderFrame(wakeInFlight());
    expect(screen.getByTestId("sandbox-tile-overlay-wake")).toBeDefined();

    fireEvent.click(screen.getByTestId("start-wake"));

    await waitFor(() => {
      expect(
        screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
      ).toBe("moving");
    });
    expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
      "Resuming",
    );
    expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
    cleanup();

    setSandboxEntry("stopped", false);
    renderFrame(wakeInFlight());
    fireEvent.click(screen.getByTestId("start-wake"));
    await waitFor(() => {
      expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
        "Starting",
      );
    });
  });

  it("keeps closed terminal content mounted but invisible and inert during a pending wake", async () => {
    setSandboxEntry("suspended", false);
    const { rerenderFrame } = renderClosedFrame(true);
    const message = screen.getByTestId("tile-closed-message");
    const closeTab = screen.getByTestId("tile-close-tab");
    expect(screen.getByTestId("sandbox-tile-overlay-wake")).toBeDefined();

    fireEvent.click(screen.getByTestId("start-wake"));
    await waitFor(() => {
      expect(
        screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
      ).toBe("moving");
    });
    expect(screen.getByTestId("tile-closed-message")).toBe(message);
    expect(message.closest(".invisible")).not.toBeNull();
    expect(message.closest("[aria-hidden='true']")).not.toBeNull();
    expect(message.closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Close tab" })).toBeNull();
    expect(
      screen.getByTestId("sandbox-tile-overlay").textContent,
    ).not.toContain("permanently closed");

    setSandboxEntry("awake", false);
    rerenderFrame();
    expect(screen.getByTestId("tile-closed-message")).toBe(message);
    expect(message.closest(".invisible")).toBeNull();
    expect(message.closest("[aria-hidden='true']")).toBeNull();
    expect(message.closest("[inert]")).toBeNull();
    expect(screen.getByRole("button", { name: "Close tab" })).toBe(closeTab);
  });

  it("does not swap a frozen overlay for a wake in flight", async () => {
    setSandboxEntry("suspended", true);
    renderFrame(wakeInFlight());
    fireEvent.click(screen.getByTestId("start-wake"));
    await waitFor(() => {
      expect(
        screen.getByTestId("start-wake").getAttribute("data-pending"),
      ).toBe("true");
    });
    expect(
      screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
    ).toBe("frozen");
  });

  it("toggles inert without remounting the body when the sandbox wakes", () => {
    setSandboxEntry("suspended", false);
    const { rerenderFrame } = renderFrame(null);
    const body = screen.getByTestId("tile-body");
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);

    setSandboxEntry("awake", false);
    rerenderFrame();

    expect(screen.getByTestId("tile-body")).toBe(body);
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull();
  });

  it.each(["first read", "retry"])(
    "keeps an asleep tile quiet after the %s returns an empty list",
    async (answer) => {
      setSandboxEntry("suspended", false);
      mocks.useRealList = true;
      if (!mocks.binding) throw new Error("missing sandbox binding");
      const api = mocks.binding.auth.listSandboxes;
      const probe = sandboxReplyProbe(api, []);
      if (answer === "retry") api.mockRejectedValueOnce(new Error("offline"));
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      render(
        <QueryClientProvider client={client}>
          {probe.measure(
            <SandboxTileStateFrame staysOpen={false}>
              <textarea data-testid="tile-body" />
            </SandboxTileStateFrame>,
          )}
        </QueryClientProvider>,
      );
      const body = screen.getByTestId("tile-body");
      const retry = "sandbox-tile-overlay-retry-list";
      if (answer === "retry") {
        const button = await screen.findByTestId(retry);
        expect(api).toHaveBeenCalledTimes(1);
        fireEvent.click(button);
        await waitFor(() => expect(screen.queryByTestId(retry)).toBeNull());
      }
      await probe.equalReply();
      expect(api).toHaveBeenCalledTimes(answer === "retry" ? 3 : 2);
      expect(
        screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
      ).toBe("asleep");
      expect(screen.getByTestId("tile-body")).toBe(body);
    },
  );

  describe("when the sandbox list's first read failed", () => {
    it("says it could not load the sandbox and offers a retry in place of Resume, which reads the list again", () => {
      setSandboxEntry("suspended", false);
      mocks.list = undefined;
      mocks.listError = true;
      renderFrame(null);

      expect(screen.getByTestId("sandbox-tile-overlay").textContent).toContain(
        "Couldn't load this sandbox.",
      );
      expect(screen.queryByTestId("sandbox-tile-overlay-wake")).toBeNull();
      const retry = screen.getByTestId("sandbox-tile-overlay-retry-list");
      expect(retry.hasAttribute("disabled")).toBe(false);

      fireEvent.click(retry);

      expect(mocks.listRefetch).toHaveBeenCalled();
    });

    it("holds the retry while the list is being read again", () => {
      setSandboxEntry("suspended", false);
      mocks.list = undefined;
      mocks.listError = true;
      mocks.listFetching = true;
      renderFrame(null);

      expect(
        screen
          .getByTestId("sandbox-tile-overlay-retry-list")
          .hasAttribute("disabled"),
      ).toBe(true);
    });

    it("offers Resume and no retry when the list lists the row", () => {
      setSandboxEntry("suspended", false);
      renderFrame(null);

      expect(screen.getByTestId("sandbox-tile-overlay-wake")).toBeDefined();
      expect(
        screen.queryByTestId("sandbox-tile-overlay-retry-list"),
      ).toBeNull();
      expect(
        screen.getByTestId("sandbox-tile-overlay").textContent,
      ).not.toContain("Couldn't load this sandbox.");
    });

    it("offers no retry while the first read is still pending, or when a later refetch failed over a good list", () => {
      setSandboxEntry("suspended", false);
      mocks.list = undefined;
      renderFrame(null);
      expect(
        screen.queryByTestId("sandbox-tile-overlay-retry-list"),
      ).toBeNull();
      cleanup();

      // A later failure keeps the last good rows: Resume stays available.
      setSandboxEntry("suspended", false);
      mocks.listError = true;
      renderFrame(null);
      expect(
        screen.queryByTestId("sandbox-tile-overlay-retry-list"),
      ).toBeNull();
      expect(screen.getByTestId("sandbox-tile-overlay-wake")).toBeDefined();
    });
  });
});

describe("<SandboxTileStateFrame /> on a computer that refuses this account", () => {
  function setWindowHost(hostId: string, targetHostId: string): void {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId,
      effectiveHostId: hostId,
      servingPeer: { kind: "computer", hostId },
      noPeerPresentation: null,
      leases: [{ hostId, status: "ready", dead: null }],
      selectionRevision: 1,
    });
  }

  function tileButtons(): readonly (string | null)[] {
    return within(screen.getByTestId("tile-door-cover"))
      .queryAllByRole("button")
      .map((button) => button.textContent);
  }

  beforeEach(() => {
    mocks.entry = hostListItemToDirectoryEntry(
      registryItem("personal"),
      "wss://relay.example.test",
    );
    setWindowHost("window-host", "window-host");
  });
  afterEach(() => {
    useSelectionAuthorityStore.getState().reset();
    useHostDoorStateStore.setState({ byHost: new Map() });
    vi.mocked(toast.error).mockClear();
  });

  it("covers the tile with message 3's words and Retry, keeps the body mounted and inert, and Retry reconnects to that computer", () => {
    noteHostDoorState({
      hostId: HOST_ID,
      kind: "keys-unavailable",
      detail: null,
    });
    renderFrame(null);
    const body = screen.getByTestId("tile-body");

    const cover = screen.getByTestId("tile-door-cover");
    expect(
      within(cover).getByText(
        "This computer needs to connect once before it can verify access",
      ),
    ).toBeTruthy();
    expect(
      within(cover).getByText("Check its connection, then retry."),
    ).toBeTruthy();
    expect(tileButtons()).toEqual(["Retry"]);
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);

    const rebuildNow = vi.fn();
    const stopHearing = onHostDoorRetry(HOST_ID, rebuildNow);
    fireEvent.click(within(cover).getByRole("button", { name: "Retry" }));
    stopHearing();
    expect(rebuildNow).toHaveBeenCalledTimes(1);

    act(() => {
      useHostDoorStateStore.setState({ byHost: new Map() });
    });
    expect(screen.queryByTestId("tile-door-cover")).toBeNull();
    expect(screen.getByTestId("tile-body")).toBe(body);
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
  });

  it("offers Switch account, and nothing else, on message 8", () => {
    noteHostDoorState({ hostId: HOST_ID, kind: "not-a-member", detail: null });
    renderFrame(null);

    expect(tileButtons()).toEqual(["Switch account"]);
  });

  it("offers no button on message 7", () => {
    noteHostDoorState({
      hostId: HOST_ID,
      kind: "membership-removed",
      detail: null,
    });
    renderFrame(null);

    expect(
      within(screen.getByTestId("tile-door-cover")).getByText(
        "You no longer have access to this team's computer",
      ),
    ).toBeTruthy();
    expect(tileButtons()).toEqual([]);
  });

  it("covers a tile of a computer the window only tries while its own is away, when nobody is signed in there", () => {
    act(() => setWindowHost(HOST_ID, "window-host"));
    noteHostDoorState({
      hostId: HOST_ID,
      kind: "nobody-signed-in",
      detail: null,
    });
    renderFrame(null);

    expect(screen.getByTestId("tile-door-cover").dataset.kind).toBe(
      "nobody-signed-in",
    );
  });

  it("covers the tile with two lines and no button when the computer's remote door says nobody is signed in there", () => {
    appHostDoorObserver(HOST_ID).refused({
      code: "UNAUTHORIZED",
      reason:
        "Host is not provisioned - run `traycer login` on the host machine to authorize it",
      retryable: true,
      doorReason: "not_provisioned",
      incompatibleMethods: null,
      upgradeGuidance: null,
    });
    expect(useHostDoorStateStore.getState().byHost.get(HOST_ID)?.kind).toBe(
      "nobody-signed-in",
    );
    renderFrame(null);

    const cover = screen.getByTestId("tile-door-cover");
    expect(
      Array.from(
        cover.querySelectorAll("p"),
        (paragraph) => paragraph.textContent,
      ),
    ).toEqual([
      "Nobody is signed in on this computer",
      "Sign in on it to use it from here.",
    ]);
    expect(tileButtons()).toEqual([]);
    expect(document.body.textContent).not.toContain("traycer login");
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);
  });

  it("leaves the tile to the window's own cover when its computer is the window's", () => {
    setWindowHost(HOST_ID, HOST_ID);
    noteHostDoorState({ hostId: HOST_ID, kind: "not-a-member", detail: null });
    renderFrame(null);

    expect(screen.queryByTestId("tile-door-cover")).toBeNull();
    expect(bodyWrapper().hasAttribute("inert")).toBe(false);
  });

  it("keeps B's credential refusal quiet while B's tile cover is drawn", async () => {
    signInForUnaryTest();
    noteHostDoorState({ hostId: HOST_ID, kind: "not-admitted", detail: null });
    renderFrame(null);
    expect(screen.getByTestId("tile-door-cover")).toBeTruthy();
    expect(isDoorCoverDrawn(HOST_ID)).toBe(true);

    const harness = await unaryDoorHarness({
      hostId: HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });
    const error = await harness.call();

    expect(harness.sentBearers).toHaveLength(2);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says B's caller line when its refusal state has no drawn cover", async () => {
    signInForUnaryTest();
    expect(isDoorCoverDrawn(HOST_ID)).toBe(false);
    const harness = await unaryDoorHarness({
      hostId: HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });
    const error = await harness.call();

    expect(harness.sentBearers).toHaveLength(2);
    expect(useHostDoorStateStore.getState().byHost.get(HOST_ID)).toMatchObject({
      kind: "not-admitted",
    });
    expect(isDoorCoverDrawn(HOST_ID)).toBe(false);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't update this task.",
      expect.objectContaining({ id: "host-error:UNAUTHORIZED:UNAUTHORIZED" }),
    );
  });
});

/** Mounts the tile-open wake the way a tile opened in this session runs it. */
function OpenedTileWake(): ReactNode {
  useSandboxWakeForOpenedTile(HOST_ID, null);
  return null;
}

describe("<SandboxTileStateFrame /> on a row that advertises capacity waiting", () => {
  it("opens the tile with a plain Resume, and only its own Resume button opts in to waiting for capacity", async () => {
    const binding = mocks.binding;
    if (binding === null) throw new Error("expected a binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const resting = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: HOST_ID,
      state: "suspended",
      capacityWaitSupported: true,
    });
    setSandboxEntry("suspended", false);
    mocks.list = { sandboxes: [resting] };
    // The list stays resting for every reader until the test says otherwise:
    // the frame's own readers read it too, so a first-read-only answer would
    // be spent on one of them.
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [resting] },
    });
    // The open's request is answered only when the test lets it, so the button
    // is pressed after that request has really been sent and answered.
    const openAnswer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb
      .mockImplementationOnce(() => openAnswer.promise)
      .mockResolvedValue({ kind: "ok", state: "awake", settled: true });
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <OpenedTileWake />
        <SandboxTileStateFrame staysOpen={false}>
          <textarea data-testid="tile-body" />
        </SandboxTileStateFrame>
      </QueryClientProvider>,
    );

    // Opening the tile is a wake nobody pressed a button for: no opt-in.
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      1,
      "sbx_1",
      "resume",
      null,
      expect.any(Number),
    );
    await act(async () => {
      openAnswer.resolve({ kind: "network-error", detail: "offline" });
      await openAnswer.promise;
    });

    // A failed automatic wake leaves the same row available for a button press.
    fireEvent.click(await screen.findByTestId("sandbox-tile-overlay-wake"));

    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      2,
      "sbx_1",
      "resume",
      { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
      expect.any(Number),
    );

    queryClient.clear();
  });
});

describe("<SandboxTileStateFrame /> while the host lists catch up with a wake", () => {
  function setRowAheadOfDirectory(
    state: HostSandboxState,
    frozen: boolean,
    rowState: HostSandboxState,
    rowFrozen: boolean,
  ): void {
    setSandboxEntry(state, frozen);
    mocks.list = {
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx_1",
          hostId: HOST_ID,
          state: rowState,
          frozen: rowFrozen,
        }),
      ],
    };
  }

  async function renderCatchingUp(hostId: string): Promise<void> {
    renderFrame(
      <InFlight
        mutationKey={sandboxMutationKeys.wakeCatchUp(hostId)}
        testId="start-catch-up"
      />,
    );
    fireEvent.click(screen.getByTestId("start-catch-up"));
    await waitFor(() =>
      expect(
        screen.getByTestId("start-catch-up").getAttribute("data-pending"),
      ).toBe("true"),
    );
  }

  function overlayKind(): string | null {
    return screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind");
  }

  it.each(["resuming", "suspended"] as const)(
    "draws no cover over an awake row while the directory still says %s",
    async (state) => {
      setRowAheadOfDirectory(state, false, "awake", false);
      await renderCatchingUp(HOST_ID);

      await waitFor(() =>
        expect(screen.queryByTestId("sandbox-tile-overlay")).toBeNull(),
      );
      expect(bodyWrapper().hasAttribute("inert")).toBe(false);
    },
  );

  it("keeps the cover over an awake row when no wake is being caught up", () => {
    setRowAheadOfDirectory("resuming", false, "awake", false);
    renderFrame(null);

    expect(overlayKind()).toBe("moving");
    expect(bodyWrapper().hasAttribute("inert")).toBe(true);
  });

  it("keeps the frozen cover during a catch-up", async () => {
    setRowAheadOfDirectory("suspended", true, "awake", true);
    await renderCatchingUp(HOST_ID);

    expect(overlayKind()).toBe("frozen");
  });

  it("shows the frozen cover during a catch-up when only the sandbox's own row says frozen", async () => {
    setRowAheadOfDirectory("resuming", false, "awake", true);
    await renderCatchingUp(HOST_ID);

    expect(overlayKind()).toBe("frozen");
  });

  it("keeps the cover during a catch-up when the sandbox's own row is not awake", async () => {
    setRowAheadOfDirectory("suspended", false, "suspended", false);
    await renderCatchingUp(HOST_ID);

    expect(overlayKind()).toBe("asleep");
  });

  it("keeps the cover while only another computer's wake is being caught up", async () => {
    setRowAheadOfDirectory("resuming", false, "awake", false);
    await renderCatchingUp("host-sbx-2");

    expect(overlayKind()).toBe("moving");
  });
});

describe("<SandboxTileStateFrame /> over a page drawn natively", () => {
  const REGISTRATION = "reg-native";
  let stopHost = (): void => {};

  /** A browser tile whose page the guest host draws outside it, over the app. */
  function NativePageTile(props: { readonly paneId: string }): ReactNode {
    const { paneId } = props;
    const surfaceRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const surface = surfaceRef.current;
      if (surface === null) return;
      const owner = Symbol("native-page-tile");
      markBrowserGuestTile(surface, REGISTRATION);
      setBrowserGuestTilePlacement(owner, {
        registrationId: REGISTRATION,
        instanceId: "tile-1",
        viewTabId: "view-1",
        viewTabKind: "draft",
        paneId,
        presented: true,
        viewport: null,
      });
      return () => clearBrowserGuestTilePlacement(owner, REGISTRATION);
    }, [paneId]);
    return <div ref={surfaceRef} data-testid="tile-body" />;
  }

  function renderNativePageFrame() {
    const queryClient = new QueryClient();
    const tree = (paneId: string): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <SandboxTileStateFrame staysOpen={false}>
          <NativePageTile paneId={paneId} />
        </SandboxTileStateFrame>
      </QueryClientProvider>
    );
    const view = render(tree("pane-1"));
    return {
      rerenderFrame: () => view.rerender(tree("pane-1")),
      moveToPane: (paneId: string) => view.rerender(tree(paneId)),
    };
  }

  function page(): HTMLElement {
    const wrapper = document.querySelector(
      `[data-browser-guest-registration="${REGISTRATION}"]`,
    );
    if (!(wrapper instanceof HTMLElement)) throw new Error("no page");
    return wrapper;
  }

  beforeEach(() => {
    const bridge = new FakeBrowserViewBridge({});
    stopHost = startPersistentBrowserGuestHost(bridge, {
      pointerDown: () => {},
      focus: () => {},
    });
    bridge.emitGuestMountRequested({
      registrationId: REGISTRATION,
      partition: "persist:native",
    });
  });
  afterEach(() => {
    cleanup();
    stopHost();
  });

  it("takes the page off screen while the sandbox sleeps, so the cover shows and takes the pointer, and draws it again when it wakes", () => {
    setSandboxEntry("awake", false);
    const { rerenderFrame } = renderNativePageFrame();
    expect(page().getAttribute("data-browser-guest-state")).toBe("presented");

    setSandboxEntry("suspended", false);
    rerenderFrame();
    expect(
      screen.getByTestId("sandbox-tile-overlay").getAttribute("data-kind"),
    ).toBe("asleep");
    expect(page().getAttribute("data-browser-guest-state")).toBe("retained");
    expect(page().style.pointerEvents).toBe("none");
    expect(page().inert).toBe(true);

    setSandboxEntry("awake", false);
    rerenderFrame();
    expect(page().getAttribute("data-browser-guest-state")).toBe("presented");
    expect(page().style.pointerEvents).toBe("auto");
  });

  it("keeps the page of a tile that opens on a sleeping sandbox off screen, and when the tile moves to another pane", () => {
    setSandboxEntry("suspended", false);
    const { moveToPane } = renderNativePageFrame();
    expect(page().getAttribute("data-browser-guest-state")).toBe("retained");

    moveToPane("pane-2");
    expect(page().getAttribute("data-browser-guest-state")).toBe("retained");
  });
});
