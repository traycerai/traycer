import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProfileEligibilityGate } from "@/components/chat/composer/use-profile-eligibility-gate";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import {
  ACCEPTED,
  answer,
  computerAnswers,
  ENVIRONMENT_ID,
  FAILED,
  getKeptSavesScope,
  isOn,
  NOT_PICKED_UP,
  open,
  openWorkDialog,
  press,
  readList,
  serviceSaves,
  setupComputerKeptSaves,
  showAccounts,
  switchWorkOff,
  teardownComputerKeptSaves,
  warned,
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

/** The provider's own Enabled switch, above its accounts. */
function providerSwitchIsUsable(): boolean {
  return !screen.getByLabelText("Enabled").hasAttribute("disabled");
}

beforeEach(setupComputerKeptSaves);
afterEach(teardownComputerKeptSaves);

describe("a saved account switch across computers, accounts, refreshes, and undo", () => {
  it("goes to the computer it was pressed on when the popover has moved to another", async () => {
    const held = await open("usage popover");
    held.b.accounts = { work: false, home: true };
    held.b.environmentId = "env-other";
    // Seen before, so the popover moves to it without drawing a loading state.
    act(() => held.show(held.b, "usage popover"));
    await waitFor(() => expect(isOn("Work")).toBe(false));
    act(() => held.show(held.a, "usage popover"));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(true));

    act(() => held.show(held.b, "usage popover"));
    expect(isOn("Work")).toBe(false);

    await serviceSaves(held, 0);
    await serviceSaves(held, 1);

    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect(held.enablement.mock.calls[1]?.[0].environmentId).toBe(
      ENVIRONMENT_ID,
    );
    expect(held.b.handOvers).toEqual([]);
    expect(isOn("Work")).toBe(false);
  });

  it("returns the row at once when the service refuses, and hands nothing over", async () => {
    const held = await open("Providers page");

    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    await act(async () => {
      held.serviceAnswers[0]?.answer({ kind: "failed", mayHaveLanded: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls.map((call) => call[0])).toEqual([
        FAILED,
      ]),
    );
    expect(held.a.handOvers).toEqual([]);
  });

  it("is not drawn on another computer", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    act(() => held.show(held.b, "Providers page"));

    await waitFor(() => expect(held.b.lists).toBe(1));
    await showAccounts("Providers page");
    await waitFor(() => expect(isOn("Work")).toBe(true));
    act(() => held.show(held.a, "Providers page"));
    await showAccounts("Providers page");
    await waitFor(() => expect(isOn("Work")).toBe(false));
  });

  it("is not drawn for another account", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    await act(() => held.signIn.switchTo("user-b"));

    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it("shows a second person the computer's value, and saves their press, while the first one's save is out", async () => {
    const held = await open("Providers page");
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));

    await act(() => held.signIn.switchTo("user-b"));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    press("Work");

    await waitFor(() => expect(held.writes).toHaveLength(2));
    expect(held.writes[1]).toEqual({ profileId: "work", enabled: false });
    await serviceSaves(held, 1);
    await serviceSaves(held, 0);
    expect(isOn("Work")).toBe(false);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(warned()).toEqual([]);
  });

  it("gives way to what the computer answers when the person refreshes", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    fireEvent.click(screen.getByLabelText("Refresh all providers"));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it("gives way to what the computer answers after an Undo on the Personal page", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    press("Home");
    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect([isOn("Work"), isOn("Home")]).toEqual([false, false]);

    await held.undo("saved");

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() => expect(isOn("Home")).toBe(true));
  });

  it.each(["needs_grant", "stale"] as const)(
    "keeps a computer's saved value when Personal undo answers %s",
    async (outcome) => {
      const held = await open("Providers page");
      await switchWorkOff(held);
      expect(isOn("Work")).toBe(false);

      await held.undo(outcome);
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(held.a.handOvers).toHaveLength(1);
      expect(isOn("Work")).toBe(false);
    },
  );

  it("keeps another environment's saved value and its timeout notice after Personal undo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    held.b.environmentId = "env-other-team";
    held.show(held.b, "Providers page");
    await waitFor(() => expect(held.b.lists).toBeGreaterThan(0));
    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.b.handOvers).toHaveLength(1));
    expect(isOn("Work")).toBe(false);

    await held.undo("saved");
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

    expect(isOn("Work")).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() =>
      expect(warned()).toEqual([
        "Saved. Old laptop hasn't picked up the change yet.",
      ]),
    );
  });

  it("reports a hung computer at 30 s without waiting for its stalled list reread", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    expect(isOn("Work")).toBe(false);

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
    expect(held.a.heldLists.length).toBeGreaterThan(0);
  });

  it("keeps a queued switch's pending state on the computer it was pressed on after moving to another", async () => {
    const held = await open("usage popover");
    // Both computers already have cached lists, so moving between them keeps the block mounted.
    held.show(held.b, "usage popover");
    await waitFor(() => expect(held.b.lists).toBeGreaterThan(0));
    held.show(held.a, "usage popover");
    await screen.findAllByLabelText("Allow agents to use Work");
    const pendingOnA = held.beside(() => {
      // Keep Computer A's providers query active while the popover shows B so
      // press 1's hand-over clears its kept save and only press 2 stays in flight.
      useProvidersListForClient(held.a.client, {
        enabled: true,
        subscribed: true,
      });
      return useProviderProfileEnablementPending(held.a.client, "claude-code");
    });
    const pendingOnB = held.beside(() =>
      useProviderProfileEnablementPending(held.b.client, "claude-code"),
    );

    press("Work");
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
    press("Work");

    held.show(held.b, "usage popover");
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));

    await serviceSaves(held, 0);
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(2));
    // Settle press 1's hand-over so Computer A no longer has a kept save:
    // pendingOnA must stay true from press 2's in-flight switch alone.
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));

    expect(pendingOnA.current("work")).toBe(true);
    expect(pendingOnB.current("work")).toBe(false);

    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect(held.writes).toEqual([
      { profileId: "work", enabled: false },
      { profileId: "work", enabled: true },
    ]);
  });

  it("suppresses the 30 s notice on a stalled reread when an arrived list already has the save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.accounts = { work: false, home: true };
    await readList(held);
    held.a.holdsLists = true;

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));

    expect(isOn("Work")).toBe(false);
    expect(warned()).toEqual([]);
  });
});

describe("what still waits for the computer after a save on its page", () => {
  it.each([true, false])(
    "keeps Send and the provider's switch closed until the computer has an account switched to %s in Settings",
    async (to) => {
      const held = await open("Providers page");
      held.a.accounts = { work: !to, home: true };
      await readList(held);
      const gate = held.beside(() =>
        useProfileEligibilityGate(held.a.client, "claude", "work", true),
      );
      await waitFor(() => expect(gate.current.disabled).toBe(to));

      press("Work");
      await serviceSaves(held, 0);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(isOn("Work")).toBe(to);
      expect(gate.current.disabled).toBe(true);
      expect(gate.current.enablePending).toBe(true);
      act(() => gate.current.enableProfile());
      expect(held.writes).toHaveLength(1);
      expect(providerSwitchIsUsable()).toBe(false);
      // The account chooser draws this list: the computer's own.
      expect(
        gate.current.providersList?.providers[0]?.profiles[0]?.enabled,
      ).toBe(!to);

      held.a.accounts = { work: to, home: true };
      await computerAnswers(held.a, 0, true);

      await waitFor(() => expect(gate.current.enablePending).toBe(false));
      expect(gate.current.disabled).toBe(!to);
      expect(providerSwitchIsUsable()).toBe(true);
    },
  );

  it("guard: keeps the composer's own Enable profile pending until the computer has it", async () => {
    const held = await open("Providers page");
    held.a.accounts = { work: false, home: true };
    await readList(held);
    const gate = held.beside(() =>
      useProfileEligibilityGate(held.a.client, "claude", "work", true),
    );
    await waitFor(() => expect(gate.current.disabled).toBe(true));

    act(() => gate.current.enableProfile());
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    expect(gate.current.enablePending).toBe(true);
    held.a.accounts = { work: true, home: true };
    await computerAnswers(held.a, 0, true);

    await waitFor(() => expect(gate.current.disabled).toBe(false));
  });

  it("guard: keeps a sign-out open until the computer has it", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    const confirmation = await screen.findByRole("dialog", {
      name: /Sign out of Work/,
    });
    fireEvent.click(
      within(confirmation).getByRole("button", { name: "Sign out" }),
    );

    await answer(held.signOuts, ACCEPTED);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    expect(held.queryClient.isMutating()).toBe(1);
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));
  });
});
