import "../../../../../__tests__/test-browser-apis";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitProvidersListPatch } from "@/hooks/providers/commit-authoritative-providers-list";
import {
  computerAnswers,
  ENVIRONMENT_ID,
  FAILED,
  getKeptSavesScope,
  HOST_A,
  isOn,
  isUsable,
  listOf,
  NOT_PICKED_UP,
  open,
  press,
  readList,
  serviceSaves,
  setupComputerKeptSaves,
  showAccounts,
  switchWorkOff,
  teardownComputerKeptSaves,
  toastedErrors,
  warned,
  type Harness,
} from "./computer-kept-saves-harness";

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => getKeptSavesScope(),
    usePersonalComputerScope: () => getKeptSavesScope(),
  }),
);

vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-effective-host-id")
  >()),
  useEffectiveHostId: () => "kept-host-a",
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
  useSystemOverlayActive: () => false,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouterState: (args: {
    readonly select: (state: {
      readonly location: {
        readonly pathname: string;
        readonly search: string;
      };
    }) => unknown;
  }) => args.select({ location: { pathname: "/settings", search: "" } }),
  useNavigate: () => () => undefined,
}));

beforeEach(setupComputerKeptSaves);
afterEach(teardownComputerKeptSaves);

describe("a saved account switch on one computer's own pages", () => {
  it.each(["Providers page", "usage popover"] as const)(
    "moves at the press on the %s and ends at the service's answer",
    async (surface) => {
      const held = await open(surface);

      press("Work");

      await waitFor(() => expect(isOn("Work")).toBe(false));
      expect(isUsable("Home")).toBe(true);
      await serviceSaves(held, 0);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      await waitFor(() => expect(isUsable("Work")).toBe(true));
      expect(isOn("Work")).toBe(false);
      expect(isUsable("Home")).toBe(true);
    },
  );

  it("stays through a list read answered with the old value during the hand-over", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);

    await readList(held);

    expect(isOn("Work")).toBe(false);
  });

  it("follows the computer's list once a list begun after its answer has arrived", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await act(async () => {
      void held.queryClient.invalidateQueries();
      await Promise.resolve();
    });
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    await computerAnswers(held.a, 0, true);
    // The list read the computer's answer asks for, beside the one already out.
    await waitFor(() => expect(held.a.heldLists).toHaveLength(2));
    await act(async () => {
      held.a.heldLists[0]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });
    expect(isOn("Work")).toBe(false);

    // Another person has switched Work back on since.
    await act(async () => {
      held.a.heldLists[1]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it.each([
    {
      name: "did not apply it",
      end: (held: Harness) => computerAnswers(held.a, 0, false),
    },
    {
      name: "failed",
      end: async (held: Harness) => {
        await act(async () => {
          held.a.handOvers[0]?.fail();
          await Promise.resolve();
        });
      },
    },
    {
      name: "had not answered for 30 s",
      end: async () => {
        await act(() => vi.advanceTimersByTimeAsync(30_000));
      },
    },
  ])(
    "shows the computer's own value and says so once when it $name",
    async ({ end }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const held = await open("Providers page");
      await switchWorkOff(held);
      const before = held.a.lists;
      expect(isOn("Work")).toBe(false);

      await end(held);

      await waitFor(() => expect(isOn("Work")).toBe(true));
      await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
      expect(held.a.lists).toBeGreaterThan(before);
    },
  );

  it("says nothing when the list it then reads has the change after all", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);
    held.a.accounts = { work: false, home: true };
    const before = held.a.lists;

    await computerAnswers(held.a, 0, false);

    await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(false);
    expect(warned()).toEqual([]);
  });

  it("sends one save at a time for two quick presses, and ends on the second", async () => {
    const held = await open("Providers page");

    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(held.writes).toEqual([{ profileId: "work", enabled: false }]);
    await serviceSaves(held, 0);
    await serviceSaves(held, 1);
    expect(held.writes).toEqual([
      { profileId: "work", enabled: false },
      { profileId: "work", enabled: true },
    ]);
    expect(isOn("Work")).toBe(true);
  });

  it("settles both saves on the second one's hand-over, sent without waiting for the first", async () => {
    const held = await open("Providers page");
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");
    await serviceSaves(held, 0);
    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    const before = held.a.lists;

    await computerAnswers(held.a, 1, true);

    await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(true);
    // Neither save is drawn over the list any more.
    held.a.accounts = { work: false, home: true };
    await readList(held);
    await waitFor(() => expect(isOn("Work")).toBe(false));
    expect(warned()).toEqual([]);
  });

  it("stays when the read the computer's answer asks for is cancelled by another", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    // As the computer's own notice of a new revision does.
    await act(async () => {
      await held.queryClient.cancelQueries();
      void held.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(held.a.heldLists).toHaveLength(2));

    expect(isOn("Work")).toBe(false);
    await act(async () => {
      held.a.heldLists[1]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it.each([
    {
      first: "hand-over answers that it was not applied",
      end: (held: Harness) => computerAnswers(held.a, 0, false),
    },
    {
      first: "30 s run out",
      end: async () => {
        await act(() => vi.advanceTimersByTimeAsync(10_000));
      },
    },
  ])(
    "keeps the second save's value after the first one's $first, and says one line",
    async ({ end }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const held = await open("Providers page");
      await switchWorkOff(held);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      press("Work");
      await serviceSaves(held, 1);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
      // The computer has the first save and never gets the second.
      held.a.accounts = { work: false, home: true };

      await end(held);

      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      expect(isOn("Work")).toBe(true);
      expect(warned()).toEqual([]);
      await computerAnswers(held.a, 1, false);
      await waitFor(() => expect(isOn("Work")).toBe(false));
      await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
    },
  );

  it("leaves the first saved value when the service refuses the second press", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);

    press("Work");
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(2));
    await act(async () => {
      held.serviceAnswers[1]?.answer({ kind: "failed", mayHaveLanded: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(toastedErrors()).toEqual([FAILED]));
    await waitFor(() => expect(isOn("Work")).toBe(false));
  });

  it("stays through a failed list read after the computer's answer, and ends at the next good one", async () => {
    const held = await open("usage popover");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    await act(async () => {
      held.a.heldLists[0]?.fail();
      await Promise.resolve();
    });
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(false);

    held.a.holdsLists = false;
    await readList(held);
    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it("stays while the app writes the list itself after the computer's answer, and ends at 30 s without a line", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    // As a local profile's switch on the same page does.
    await act(() =>
      commitProvidersListPatch({
        queryClient: held.queryClient,
        hostId: HOST_A.hostId,
        update: (previous) => ({
          ...listOf({ work: true, home: false }, ENVIRONMENT_ID),
          native: previous.native,
        }),
      }),
    );
    await waitFor(() => expect(isOn("Home")).toBe(false));
    expect(isOn("Work")).toBe(false);
    const before = held.a.lists;

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(held.a.lists).toBe(before + 1);
    expect(warned()).toEqual([]);
  });

  it("ends at its own computer's next good list read, whatever the app's active computer does", async () => {
    const held = await open("Providers page");
    act(() => held.show(held.b, "Providers page"));
    await waitFor(() => expect(held.b.lists).toBe(1));
    await showAccounts("Providers page");
    // The app's one client reaches the active computer by name.
    const named = held.b.client.createRequesterForHostId.bind(held.b.client);
    vi.spyOn(held.b.client, "createRequesterForHostId").mockImplementation(
      (hostId) => (hostId === HOST_A.hostId ? held.a.client : named(hostId)),
    );
    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.b.handOvers).toHaveLength(1));
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    expect(isOn("Work")).toBe(false);

    await computerAnswers(held.b, 0, true);

    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it("keeps a save made while a refresh was out, when the refresh answers from before it", async () => {
    const held = await open("Providers page");
    held.a.holdsLists = true;
    fireEvent.click(screen.getByLabelText("Refresh all providers"));
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));
    held.a.holdsLists = false;
    await switchWorkOff(held);

    await act(async () => {
      held.a.heldLists[0]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));
    expect(isOn("Work")).toBe(false);
  });
});
