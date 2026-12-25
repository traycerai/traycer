import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { drawnFromNow } from "@/hooks/environment/__tests__/drawn-from-now";
import {
  ACCEPTED,
  ENVIRONMENT_ID,
  FAILED,
  getKeptSavesScope,
  listOf,
  open,
  openWorkDialog,
  press,
  readList,
  setupComputerKeptSaves,
  teardownComputerKeptSaves,
  toastedErrors,
  workSwatch,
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

/** The page's computer takes what it was handed, and lists `listed` from then on. */
async function computerCatchesUp(
  held: Harness,
  listed: ProvidersListResponse,
): Promise<void> {
  await waitFor(() => expect(held.a.handOvers.length).toBeGreaterThan(0));
  held.a.holdsLists = true;
  held.a.handOvers.forEach((handOver) => handOver.answer({ applied: true }));
  await waitFor(() => expect(held.a.heldLists.length).toBeGreaterThan(0));
  held.a.heldLists.forEach((list) => list.answer(listed));
  await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));
  await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
}

/** The list once the computer has a change to Work: null when it is removed. */
function listedWithWork(
  change: (
    work: ProvidersListResponse["providers"][number]["profiles"][number],
  ) => ProvidersListResponse["providers"][number]["profiles"][number] | null,
): ProvidersListResponse {
  const list = listOf({ work: true, home: true }, ENVIRONMENT_ID);
  return {
    ...list,
    providers: list.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.flatMap((profile) => {
        if (profile.profileId !== "work") return [profile];
        const changed = change(profile);
        return changed === null ? [] : [changed];
      }),
    })),
  };
}

/** What the account's switches show: one value while they agree. */
function switchValue(label: "Work" | "Home"): string {
  const shown = document.querySelectorAll(
    `[aria-label="Allow agents to use ${label}"]`,
  );
  return [
    ...new Set(
      Array.from(shown, (element) => element.getAttribute("aria-checked")),
    ),
  ].join("/");
}

/** "dialog" while one is open, then what the page behind it shows. */
function behindDialog(read: () => string): () => string {
  return () =>
    document.querySelector('[role="dialog"]') === null ? read() : "dialog";
}

/** Every control's name that says one of the accounts `names`. */
function accountNames(names: RegExp): string {
  const labels = Array.from(
    document.querySelectorAll("[aria-label]"),
    (element) => element.getAttribute("aria-label") ?? "",
  );
  return [...new Set(labels.filter((label) => names.test(label)))].join(", ");
}

beforeEach(setupComputerKeptSaves);
afterEach(teardownComputerKeptSaves);

describe("every value a row draws, from the press until the computer lists it", () => {
  it.each([
    { surface: "Providers page", to: false },
    { surface: "Providers page", to: true },
    { surface: "usage popover", to: false },
    { surface: "usage popover", to: true },
  ] as const)(
    "an account switched to $to on the $surface",
    async ({ surface, to }) => {
      const held = await open(surface);
      held.a.accounts = { work: !to, home: true };
      await readList(held);
      const drawn = drawnFromNow(() => switchValue("Work"));

      press("Work");
      await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
      held.serviceAnswers[0]?.answer({ kind: "ok" });
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      held.a.accounts = { work: to, home: true };
      await computerCatchesUp(held, listOf(held.a.accounts, ENVIRONMENT_ID));

      expect(drawn).toEqual([String(!to), String(to)]);
    },
  );

  it("an account renamed", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    const drawn = drawnFromNow(
      behindDialog(() => accountNames(/Work|Renamed/)),
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(held.renames).toHaveLength(1));
    held.renames[0]?.answer({ ...ACCEPTED, name: "Renamed" });
    await computerCatchesUp(
      held,
      listedWithWork((work) => ({ ...work, label: "Renamed" })),
    );

    expect(drawn).toEqual(["dialog", accountNames(/Renamed/)]);
    expect(accountNames(/Work/)).toBe("");
  });

  it("an account recoloured", async () => {
    const held = await open("Providers page");
    const before = workSwatch();
    const dialog = await openWorkDialog();
    const color = PROVIDER_PROFILE_ACCENT_COLORS[2];
    fireEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${color}` }),
    );
    const drawn = drawnFromNow(behindDialog(() => String(workSwatch())));

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(held.colors).toHaveLength(1));
    held.colors[0]?.answer({ kind: "ok" });
    await computerCatchesUp(
      held,
      listedWithWork((work) => ({ ...work, accentColor: color })),
    );

    expect(workSwatch()).not.toBe(before);
    expect(drawn).toEqual(["dialog", workSwatch()]);
  });

  it("an account removed", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove profile" }),
    );
    const confirm = await screen.findByRole("button", { name: "Remove" });
    const drawn = drawnFromNow(behindDialog(() => accountNames(/Work|Home/)));

    fireEvent.click(confirm);
    await waitFor(() => expect(held.removals).toHaveLength(1));
    held.removals[0]?.answer(ACCEPTED);
    await computerCatchesUp(
      held,
      listedWithWork(() => null),
    );

    expect(drawn).toEqual(["dialog", accountNames(/Home/)]);
    expect(accountNames(/Work/)).toBe("");
  });

  it.each(["Providers page", "usage popover"] as const)(
    "an account switch the service refuses, on the %s",
    async (surface) => {
      const held = await open(surface);
      const drawn = drawnFromNow(() => switchValue("Work"));

      press("Work");
      await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
      held.serviceAnswers[0]?.answer({ kind: "failed", mayHaveLanded: false });
      await waitFor(() => expect(toastedErrors()).toEqual([FAILED]));
      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(drawn).toEqual(["true", "false", "true"]);
    },
  );
});
