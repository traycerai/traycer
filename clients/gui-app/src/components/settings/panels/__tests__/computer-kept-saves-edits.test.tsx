import "../../../../../__tests__/test-browser-apis";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import {
  ACCEPTED,
  answer,
  computerAnswers,
  FAILED,
  getKeptSavesScope,
  HOST_A,
  isOn,
  open,
  openWorkDialog,
  press,
  profileMenuButton,
  readList,
  serviceSaves,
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

function pickColor(dialog: HTMLElement): void {
  fireEvent.click(
    within(dialog).getByRole("button", {
      name: `Use color ${PROVIDER_PROFILE_ACCENT_COLORS[2]}`,
    }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
}

/** The service's account records, taking each write with `status`. */
function serviceAnswersWritesWith(held: Harness, status: number): void {
  held.enablement.mockRestore();
  held.recolor.mockRestore();
  const signedInFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/items")) return signedInFetch(input, init);
      if (init?.method === "PUT") {
        return Promise.resolve(Response.json({}, { status }));
      }
      return Promise.resolve(
        Response.json({
          items: [
            {
              kind: "managed_profile",
              key: "claude:work",
              value: { enabled: true },
              revision: 1,
            },
          ],
        }),
      );
    },
  );
}

beforeEach(setupComputerKeptSaves);
afterEach(teardownComputerKeptSaves);

describe("an account edited from one computer's Providers page", () => {
  it("closes the dialog at the service's answer and shows the new name", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await answer(held.renames, { ...ACCEPTED, name: "Renamed" });
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Renamed")).not.toBeNull();
  });

  it("removes an account renamed a moment before, with neither save on the computer", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await answer(held.renames, { ...ACCEPTED, name: "Renamed" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const again = await openWorkDialog();
    fireEvent.click(
      within(again).getByRole("button", { name: "Remove profile" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await answer(held.removals, ACCEPTED);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Renamed")).toBeNull();
    expect(profileMenuButton("Work")).toBeNull();
    expect(profileMenuButton("Home")).not.toBeNull();
  });

  it("closes the dialog at the service's answer and shows the new colour", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    const before = workSwatch();
    pickColor(dialog);

    await answer(held.colors, { kind: "ok" });
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(workSwatch()).not.toBe(before);
  });

  it("drops a removed account at the service's answer, on the page and in usage, and reads the other lists once the computer has it", async () => {
    const held = await open("Providers page");
    let harnessReads = 0;
    held.beside(() =>
      useQuery(
        queryOptions({
          queryKey: hostQueryKeys.method<
            HostRpcRegistry,
            "agent.gui.listHarnesses"
          >(HOST_A.hostId, "agent.gui.listHarnesses", {}),
          queryFn: () => {
            harnessReads += 1;
            return harnessReads;
          },
        }),
      ),
    );
    await waitFor(() => expect(harnessReads).toBe(1));
    const dialog = await openWorkDialog();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove profile" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    await answer(held.removals, ACCEPTED);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Work")).toBeNull();
    expect(profileMenuButton("Home")).not.toBeNull();
    expect(harnessReads).toBe(1);
    act(() => held.show(held.a, "usage popover"));
    await screen.findByLabelText("Allow agents to use Home");
    expect(screen.queryByLabelText("Allow agents to use Work")).toBeNull();

    held.a.accounts = { work: false, home: true };
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(harnessReads).toBe(2));
  });

  it.each([
    {
      status: 500,
      said: "Couldn't confirm this change was saved.",
      reads: 1,
    },
    { status: 422, said: FAILED, reads: 0 },
  ])(
    "says whether an account switch answered with $status may have been saved, and reads the list $reads times",
    async ({ status, said, reads }) => {
      const held = await open("Providers page");
      serviceAnswersWritesWith(held, status);
      const before = held.a.lists;

      press("Work");

      await waitFor(() => expect(toastedErrors()).toEqual([said]));
      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      expect(held.a.lists).toBe(before + reads);
    },
  );

  it.each([
    { status: 500, said: "Couldn't confirm this change was saved." },
    { status: 422, said: "Couldn't recolor profile." },
  ])(
    "says whether an account colour answered with $status may have been saved",
    async ({ status, said }) => {
      const held = await open("Providers page");
      serviceAnswersWritesWith(held, status);
      const dialog = await openWorkDialog();

      pickColor(dialog);

      expect(await within(dialog).findByText(said)).toBeTruthy();
    },
  );

  it("guard: says a computer too old for the call needs an update", async () => {
    const held = await open("Providers page");
    held.a.environmentId = undefined;
    await readList(held);

    press("Work");

    await waitFor(() =>
      expect(toastedErrors()).toEqual([HOST_UNSUPPORTED_MESSAGE]),
    );
  });
});

describe("usage of an account switched on from the popover", () => {
  it("is not asked for until the computer's own list has the account on", async () => {
    const held = await open("Providers page");
    held.a.accounts = { work: false, home: true };
    await readList(held);
    // The popover opens with nothing read about either account's usage.
    held.queryClient.removeQueries({
      queryKey: hostQueryKeys.methodScope(
        HOST_A.hostId,
        "host.getRateLimitUsage",
      ),
    });
    held.a.usageAsked.length = 0;
    act(() => held.show(held.a, "usage popover"));
    await screen.findByLabelText("Allow agents to use Home");
    await waitFor(() => expect(held.a.usageAsked).toContain("home"));
    expect(isOn("Work")).toBe(false);

    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    await readList(held);
    expect(isOn("Work")).toBe(true);
    expect(held.a.usageAsked).not.toContain("work");

    held.a.accounts = { work: true, home: true };
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.usageAsked).toContain("work"));
  });
});
