import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import {
  budgetCatalogue,
  readinessCatalogue,
} from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const harness = vi.hoisted(() => ({
  user: null as AuthenticatedUser | null,
  getSandboxCatalogue: vi.fn<() => Promise<SandboxCatalogueFetchResult>>(),
  createSandbox:
    vi.fn<(input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>>(),
  getTeamEnvironment:
    vi.fn<(teamId: string) => Promise<TeamEnvironmentFetchResult>>(),
  toastError: vi.fn(),
  signInEra: 0,
}));

vi.mock("@/lib/host", () => {
  const auth = {
    environmentCloud: () => {
      const era = harness.signInEra;
      return { onOriginSignIn: () => harness.signInEra === era };
    },
    getSandboxCatalogue: harness.getSandboxCatalogue,
    createSandbox: harness.createSandbox,
    getTeamEnvironment: harness.getTeamEnvironment,
  };
  const directory = {
    refresh: () => Promise.resolve([]),
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  };
  return { useHostBinding: () => ({ auth, directory }) };
});
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: harness.user }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/hooks/sandboxes/use-team-bundle-balances", () => ({
  useTeamBundleBalances: () => () => 0,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: { error: harness.toastError, warning: vi.fn() },
}));

import { PoolComposerActions } from "@/components/composer/pool-composer-actions";

const OFFERED: SandboxCatalogueFetchResult = {
  kind: "ok",
  catalogue: readinessCatalogue({ warm: 0, coldCreateMeasuredMs: 60_000 }),
};
const NOTHING_OFFERED: SandboxCatalogueFetchResult = {
  kind: "ok",
  catalogue: { providers: [] },
};
const UNREACHABLE: SandboxCatalogueFetchResult = {
  kind: "network-error",
  detail: "",
};
const UNREACHABLE_MESSAGE = "Couldn't reach Traycer. Try again in a moment.";
const SIZES_NOT_LOADED = "Sizes and regions couldn't be loaded.";
const NOT_STARTED = "Nothing has started. Press again to start at this price.";
const PRICE_NOT_LOADED =
  "The price couldn't be loaded, so nothing was started.";
// The smallest listed size is larger than the staged one and there are no unit
// rates, so the answer is creatable and carries no price for it.
const UNPRICED: SandboxCatalogueFetchResult = {
  kind: "ok",
  catalogue: {
    providers: budgetCatalogue(480_000).providers.map((provider) => ({
      ...provider,
      shapes: [
        { cpus: 8, memoryMb: 16384, diskMb: 20480, default: false },
        { cpus: 2, memoryMb: 4096, diskMb: 20480, default: true },
      ],
    })),
  },
};

function renderActions() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PoolComposerActions
        epicId={null}
        surfaceKey="landing-test"
        place={vi.fn()}
        watchPlacement={null}
        releaseNamedHostOnConnect={null}
        afterSandboxReady={null}
      />
    </QueryClientProvider>,
  );
  return queryClient;
}

/** One provider listing a single size, at the same price whatever the size. */
function listedCatalogue(
  cpus: number,
  memoryMb: number,
): Extract<SandboxCatalogueFetchResult, { readonly kind: "ok" }> {
  return {
    kind: "ok",
    catalogue: {
      providers: budgetCatalogue(480_000).providers.map((provider) => ({
        ...provider,
        shapes: [{ cpus, memoryMb, diskMb: 20480, default: true }],
      })),
    },
  };
}

const LISTED = listedCatalogue(2, 4096);
const REPRICED: SandboxCatalogueFetchResult = {
  kind: "ok",
  catalogue: {
    providers: LISTED.catalogue.providers.map((provider) => ({
      ...provider,
      regions: provider.regions.map((region) => ({
        ...region,
        fromPriceMcPerHour: { awakeMc: 8000, suspendedMc: 4, stoppedMc: 2 },
      })),
    })),
  },
};
const RESIZED = listedCatalogue(4, 8192);

/** Moves the clock past the half second a press-loaded price takes to count. */
function seePrice(): void {
  vi.setSystemTime(Date.now() + 501);
}

function startButton(): HTMLElement {
  return screen.getByRole("button", { name: "Start a sandbox" });
}

/** The price line the button names as its description. */
function offerText(): string {
  const id = startButton().getAttribute("aria-describedby");
  return document.getElementById(id ?? "")?.textContent ?? "";
}

async function failedCatalogue(): Promise<HTMLElement> {
  renderActions();
  await waitFor(() =>
    expect(startButton().hasAttribute("disabled")).toBe(false),
  );
  return startButton();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  harness.user = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    [teamSubscription(100)],
  );
  harness.getSandboxCatalogue.mockReset();
  harness.createSandbox.mockReset();
  harness.createSandbox.mockResolvedValue({
    kind: "network-error",
    detail: "offline",
  });
  harness.getTeamEnvironment.mockReset();
  harness.getTeamEnvironment.mockResolvedValue({
    kind: "ok",
    environmentId: "team-env",
  });
  harness.toastError.mockReset();
  harness.signInEra = 0;
  act(() =>
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u1", username: "u1" },
      profile: { userId: "u1", userName: "u1", email: "u1@example.test" },
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("PoolComposerActions while the sandbox catalogue has not answered", () => {
  it("starts nothing on a press while the first read loads, shows the price, then creates on a fresh press", async () => {
    const read = Promise.withResolvers<SandboxCatalogueFetchResult>();
    harness.getSandboxCatalogue.mockReturnValue(read.promise);
    renderActions();
    expect(startButton().hasAttribute("disabled")).toBe(false);

    fireEvent.click(startButton());
    await act(async () => {
      read.resolve(OFFERED);
      await read.promise;
    });

    await screen.findByText(NOT_STARTED);
    expect(offerText()).toContain("an hour");
    expect(harness.createSandbox).not.toHaveBeenCalled();
    seePrice();
    fireEvent.click(startButton());
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
  });

  it("creates nothing for a pointer press that went down before the price and came up after it", async () => {
    const read = Promise.withResolvers<SandboxCatalogueFetchResult>();
    harness.getSandboxCatalogue.mockReturnValue(read.promise);
    renderActions();
    fireEvent.pointerDown(startButton());
    await act(async () => {
      read.resolve(OFFERED);
      await read.promise;
    });
    await waitFor(() => expect(offerText()).toContain("an hour"));
    seePrice();

    fireEvent.click(startButton(), { detail: 1 });

    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it.each([
    {
      change: "price",
      via: "Space",
      refreshed: REPRICED,
      down: () => fireEvent.keyDown(startButton(), { key: " " }),
      up: () => {
        fireEvent.keyUp(startButton(), { key: " " });
        fireEvent.click(startButton(), { detail: 0 });
      },
    },
    {
      change: "price",
      via: "the pointer",
      refreshed: REPRICED,
      down: () => fireEvent.pointerDown(startButton()),
      up: () => {
        fireEvent.pointerUp(startButton());
        fireEvent.click(startButton(), { detail: 1 });
      },
    },
    {
      change: "size at the same price",
      via: "Space",
      refreshed: RESIZED,
      down: () => fireEvent.keyDown(startButton(), { key: " " }),
      up: () => {
        fireEvent.keyUp(startButton(), { key: " " });
        fireEvent.click(startButton(), { detail: 0 });
      },
    },
  ])(
    "creates nothing when a refresh changes the $change while $via is down, and once on a fresh press",
    async ({ refreshed, down, up }) => {
      harness.getSandboxCatalogue.mockResolvedValue(LISTED);
      const queryClient = renderActions();
      await waitFor(() => expect(offerText()).toContain("an hour"));
      const before = offerText();

      down();
      harness.getSandboxCatalogue.mockResolvedValue(refreshed);
      await act(() => queryClient.invalidateQueries());
      await waitFor(() => expect(offerText()).not.toBe(before));
      const after = offerText();
      up();

      // A start turns the button off at once, before its request goes out.
      expect(startButton().hasAttribute("disabled")).toBe(false);
      expect(harness.createSandbox).not.toHaveBeenCalled();
      expect(offerText()).toBe(after);
      down();
      up();
      await waitFor(() =>
        expect(harness.createSandbox).toHaveBeenCalledTimes(1),
      );
    },
  );

  it("creates nothing for a pointer dragged from the Personal row to a team's row, and once on a fresh press there", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(OFFERED);
    renderActions();
    await waitFor(() => expect(offerText()).toContain("an hour"));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const [personalRow, teamRow] = await screen.findAllByRole("menuitem");

    fireEvent.pointerDown(personalRow);
    // The menu itself picks the row the pointer is let go over.
    fireEvent.pointerUp(teamRow);

    expect(harness.getTeamEnvironment).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(teamRow.isConnected).toBe(true);
    fireEvent.pointerDown(teamRow);
    fireEvent.pointerUp(teamRow);
    fireEvent.click(teamRow);
    await waitFor(() =>
      expect(harness.createSandbox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ environmentId: "team-env" }),
      ),
    );
  });

  it.each(["Enter", " "])(
    "creates nothing while %j is held on a menu row across the catalogue's answer, and once on a fresh press",
    async (key) => {
      const read = Promise.withResolvers<SandboxCatalogueFetchResult>();
      harness.getSandboxCatalogue.mockReturnValue(read.promise);
      renderActions();
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Host: none selected" }),
        { button: 0 },
      );
      const teamRow = (await screen.findAllByRole("menuitem"))[1];
      expect(teamRow.getAttribute("aria-disabled")).not.toBe("true");
      const hold = (): void => {
        for (let n = 0; n < 20; n += 1)
          fireEvent.keyDown(teamRow, { key, repeat: true });
      };

      fireEvent.keyDown(teamRow, { key });
      hold();
      await act(async () => {
        read.resolve(OFFERED);
        await read.promise;
      });
      await waitFor(() => expect(teamRow.textContent).toContain("an hour"));
      seePrice();
      hold();

      expect(harness.createSandbox).not.toHaveBeenCalled();
      expect(teamRow.isConnected).toBe(true);
      fireEvent.keyUp(teamRow, { key });
      fireEvent.keyDown(teamRow, { key });
      await waitFor(() =>
        expect(harness.createSandbox).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ environmentId: "team-env" }),
        ),
      );
    },
  );

  it("only shows the price on the first press after a failed read, and creates on a press made once it was seen", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    const button = await failedCatalogue();
    harness.getSandboxCatalogue.mockResolvedValue(OFFERED);

    fireEvent.click(button);

    await screen.findByText(NOT_STARTED);
    expect(offerText()).toContain("an hour");
    // Within half a second of the price appearing: not an answer to it.
    fireEvent.click(button);
    expect(screen.queryByText(NOT_STARTED)).not.toBeNull();
    expect(harness.createSandbox).not.toHaveBeenCalled();

    seePrice();
    fireEvent.click(button);

    await waitFor(() =>
      expect(harness.createSandbox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          environmentId: null,
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          region: "us-east",
        }),
      ),
    );
  });

  it("does not take the second half of a double click as an answer to the price", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    const button = await failedCatalogue();
    harness.getSandboxCatalogue.mockResolvedValue(OFFERED);
    fireEvent.click(button, { detail: 1 });
    await screen.findByText(NOT_STARTED);
    seePrice();

    fireEvent.click(button, { detail: 2 });

    // A press that counts clears the line at once.
    expect(screen.queryByText(NOT_STARTED)).not.toBeNull();
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("cancels the click of a held Enter key", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    const button = await failedCatalogue();

    expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(
      false,
    );
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
  });

  it("says the price couldn't be loaded and creates nothing when the answer has none for the row", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    const button = await failedCatalogue();
    harness.getSandboxCatalogue.mockResolvedValue(UNPRICED);

    fireEvent.click(button);

    await waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        PRICE_NOT_LOADED,
      ),
    );
    expect(screen.queryByText(NOT_STARTED)).toBeNull();
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("starts on exactly one click when the price is already shown", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(OFFERED);
    renderActions();
    await waitFor(() => expect(offerText()).toContain("an hour"));

    fireEvent.click(startButton(), { detail: 1 });

    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
  });

  it("shows one error toast with the catalogue's message and creates nothing when the re-read fails too", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    const button = await failedCatalogue();

    fireEvent.click(button);

    await waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        SIZES_NOT_LOADED,
        { description: UNREACHABLE_MESSAGE },
      ),
    );
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("shows Start a sandbox disabled with the can't-be-created tooltip when no size is offered", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(NOTHING_OFFERED);
    renderActions();
    await waitFor(() =>
      expect(startButton().parentElement?.tagName).toBe("SPAN"),
    );

    expect(startButton().hasAttribute("disabled")).toBe(true);
    const wrapper = startButton().parentElement;
    if (wrapper === null) throw new Error("Expected the tooltip wrapper");
    fireEvent.focus(wrapper);
    expect(
      (
        await screen.findAllByText(
          "Sandboxes can't be created on this account right now.",
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it("offers the team's row as failed in the chevron and creates for that team on the press after its price is shown", async () => {
    harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
    await failedCatalogue();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const rows = await screen.findAllByRole("menuitem", {
      name: new RegExp(SIZES_NOT_LOADED),
    });
    const teamRow = rows[1];
    expect(teamRow.getAttribute("aria-disabled")).not.toBe("true");
    harness.getSandboxCatalogue.mockResolvedValue(OFFERED);

    fireEvent.click(teamRow);

    // The menu stays open and the row shows its own price, so nothing under the
    // button (aria-hidden behind the menu) asks for another press.
    await waitFor(() => {
      expect(teamRow.textContent).not.toContain(SIZES_NOT_LOADED);
      expect(
        screen
          .getByRole("button", { name: "Start a sandbox", hidden: true })
          .getAttribute("aria-busy"),
      ).toBe("false");
    });
    expect(screen.queryByText(NOT_STARTED)).toBeNull();
    expect(harness.createSandbox).not.toHaveBeenCalled();

    seePrice();
    fireEvent.click(teamRow);

    await waitFor(() =>
      expect(harness.createSandbox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ environmentId: "team-env", os: "linux" }),
      ),
    );
  });

  it.each([
    {
      via: "the Start a sandbox button",
      press: () => fireEvent.click(startButton()),
    },
    {
      via: "a chevron row",
      press: async () => {
        fireEvent.pointerDown(
          screen.getByRole("button", { name: "Host: none selected" }),
          { button: 0 },
        );
        fireEvent.click(
          (
            await screen.findAllByRole("menuitem", {
              name: new RegExp(SIZES_NOT_LOADED),
            })
          )[1],
        );
      },
    },
  ])(
    "offers and creates nothing when the sign-in changes while $via re-reads the catalogue",
    async ({ press }) => {
      harness.getSandboxCatalogue.mockResolvedValue(UNREACHABLE);
      await failedCatalogue();
      const reread = Promise.withResolvers<SandboxCatalogueFetchResult>();
      harness.getSandboxCatalogue.mockReturnValue(reread.promise);
      const reads = harness.getSandboxCatalogue.mock.calls.length;
      await press();
      await waitFor(() =>
        expect(harness.getSandboxCatalogue.mock.calls.length).toBeGreaterThan(
          reads,
        ),
      );

      await act(async () => {
        harness.signInEra += 1;
        reread.resolve(OFFERED);
        await reread.promise;
      });

      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Start a sandbox", hidden: true })
            .getAttribute("aria-busy"),
        ).toBe("false"),
      );
      expect(screen.queryByText(NOT_STARTED)).toBeNull();
      expect(harness.createSandbox).not.toHaveBeenCalled();
      expect(harness.getTeamEnvironment).not.toHaveBeenCalled();
      expect(harness.toastError).not.toHaveBeenCalled();
    },
  );
});
