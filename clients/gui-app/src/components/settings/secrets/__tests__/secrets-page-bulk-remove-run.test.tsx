import {
  VERSION_2_ID,
  createRoleStore,
  drawn,
  environmentRow,
  holdLists,
  liveNames,
  pollList,
  rowOf,
  secretRequests,
  setRoleUnknown,
  settled,
  type MountedPage,
} from "./secrets-page-environment-test-support";
import {
  OTHER,
  STRIPE,
  THIRD,
  boxOf,
  holdRemoves,
  isChecked,
  mountBulk,
  removeSelected,
  rowAlert,
  selectedLine,
  tick,
} from "./secrets-bulk-remove-test-support";
import {
  PERSONAL_HOST_ID,
  type RoleStore,
} from "./secrets-page-environment-test-page";
import {
  act,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import {
  controlTeamSignIn,
  requireTeamHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { PERSONAL_SECRETS_READ_FAILED } from "@/lib/sandboxes/secrets-page-copy";

const removes = (harness: TeamPageHarness): string[] =>
  secretRequests(harness).filter((request) => request === "POST /remove");

/** Follows the revision this computer runs, as Settings does on Personal. */
async function followRevision(harness: TeamPageHarness): Promise<void> {
  recordNegotiatedHostMethods(PERSONAL_HOST_ID, ["environment.status"]);
  onTestFinished(resetNegotiatedManifests);
  renderHook(
    () =>
      useEnvironmentStatusRead(requireTeamHostClient(), PERSONAL_HOST_ID, true),
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => {
    expect(harness.paramsOf("environment.status").length).toBeGreaterThan(0);
  });
  await settled(harness);
}

/** The computer runs a new revision, as it does once a Remove reaches it. */
async function reportNewRevision(harness: TeamPageHarness): Promise<void> {
  act(() => {
    harness.queryClient.setQueriesData<EnvironmentStatusResponse>(
      {
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("environment.status"),
      },
      (held) =>
        held === undefined
          ? held
          : { ...held, receivedRevision: 77, appliedRevision: 77 },
    );
  });
  // The cancelled reads settle, and the page draws what they left.
  for (let turn = 0; turn < 4; turn += 1) await drawn();
}

/** Confirms the ticked keys and returns with the first request held. */
async function removeHeld(
  user: UserEvent,
  options: {
    readonly max: number;
    readonly names: readonly string[];
    readonly roleStore: RoleStore | undefined;
  },
): Promise<MountedPage & { readonly held: ReadonlyArray<() => void> }> {
  const mounted = await mountBulk({
    secrets: [STRIPE, OTHER, THIRD],
    max: options.max,
    roleStore: options.roleStore,
  });
  await tick(user, ...options.names);
  const held = holdRemoves(mounted.harness);
  await removeSelected(user);
  await waitFor(() => {
    expect(held).toHaveLength(1);
  });
  return { ...mounted, held };
}

describe("the list read after each request", () => {
  it("keeps a removed key's row Removing while other reads of the page end", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await followRevision(harness);
    await tick(user, "STRIPE_KEY");
    const lists = holdLists(harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(lists).toHaveLength(1);
    });

    await reportNewRevision(harness);

    // The page's own read, asked again, is held too.
    expect(lists).toHaveLength(2);
    expect(rowOf("STRIPE_KEY").textContent).toContain("Removing");
    expect(
      within(rowOf("STRIPE_KEY"))
        .getByTestId("secret-row-menu")
        .getAttribute("aria-disabled"),
    ).toBe("true");

    for (const release of lists) release();
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    await settled(harness);
  });

  it("holds the next request back until it has answered", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 1,
      roleStore: undefined,
    });
    await followRevision(harness);
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    const held = holdRemoves(harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    const lists = holdLists(harness);
    held[0]();
    await waitFor(() => {
      expect(lists).toHaveLength(1);
    });

    await reportNewRevision(harness);
    expect(lists).toHaveLength(2);
    expect(held).toHaveLength(1);

    lists[0]();
    await waitFor(() => {
      expect(held).toHaveLength(2);
    });
    held[1]();
    await waitFor(() => {
      expect(lists.length).toBeGreaterThan(2);
    });
    for (const release of lists) release();
    await waitFor(() => {
      expect(liveNames()).toEqual(["THIRD_KEY"]);
    });
    await settled(harness);
  });
});

describe("a confirmed run whose page goes away", () => {
  it("still sends every request, each after the list was read again", async () => {
    const user = userEvent.setup();
    const { harness, state, held, unmount } = await removeHeld(user, {
      max: 1,
      names: ["STRIPE_KEY", "OTHER_KEY"],
      roleStore: undefined,
    });
    const lists = holdLists(harness);

    unmount();
    held[0]();
    await waitFor(() => {
      expect(lists).toHaveLength(1);
    });
    await drawn();
    expect(held).toHaveLength(1);
    lists[0]();
    await waitFor(() => {
      expect(held).toHaveLength(2);
    });
    held[1]();
    await waitFor(() => {
      expect(lists).toHaveLength(2);
    });
    lists[1]();
    await settled(harness);

    expect(state.secrets.map((secret) => secret.name)).toEqual(["THIRD_KEY"]);
    expect(removes(harness)).toHaveLength(2);
  });

  it("is still running on the page opened again, which starts no second run", async () => {
    const user = userEvent.setup();
    const { harness, held, remount } = await removeHeld(user, {
      max: 1,
      names: ["STRIPE_KEY", "OTHER_KEY"],
      roleStore: undefined,
    });

    remount();
    await environmentRow("STRIPE_KEY");
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    for (const name of ["STRIPE_KEY", "OTHER_KEY"]) {
      expect(rowOf(name).textContent).toContain("Removing");
      expect(boxOf(name).hasAttribute("disabled")).toBe(true);
    }
    await tick(user, "THIRD_KEY");
    await user.click(screen.getByTestId("secrets-selection-remove"));
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();

    held[0]();
    await waitFor(() => {
      expect(held).toHaveLength(2);
    });
    expect(rowOf("OTHER_KEY").textContent).toContain("Removing");
    held[1]();
    await waitFor(() => {
      expect(liveNames()).toEqual(["THIRD_KEY"]);
    });
    await settled(harness);
    await drawn();

    expect(removes(harness)).toHaveLength(2);
    expect(selectedLine()).toBe("1 selected");
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(3);
    });
    held[2]();
    await waitFor(() => {
      expect(liveNames()).toEqual([]);
    });
  });

  it("leaves a key it did not remove selected with why, whenever the page is opened", async () => {
    const user = userEvent.setup();
    const { harness, state, held, unmount, remount } = await removeHeld(user, {
      max: 100,
      names: ["STRIPE_KEY", "OTHER_KEY"],
      roleStore: undefined,
    });
    state.secrets = [{ ...STRIPE, versionId: VERSION_2_ID }, OTHER, THIRD];

    unmount();
    held[0]();
    await settled(harness);
    remount();
    await environmentRow("STRIPE_KEY");
    await settled(harness);

    expect(liveNames()).toEqual(["STRIPE_KEY", "THIRD_KEY"]);
    expect(rowAlert("STRIPE_KEY")).toBe("Not removed: its value changed.");
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(selectedLine()).toBe("1 selected");

    // Unticked, the key is an ordinary row on every later visit too.
    await tick(user, "STRIPE_KEY");
    remount();
    await environmentRow("STRIPE_KEY");
    await settled(harness);
    expect(rowAlert("STRIPE_KEY")).toBeNull();
    expect(selectedLine()).toBeNull();
  });

  it("is nobody's once its sign-in has ended", async () => {
    const user = userEvent.setup();
    const { harness, state, held, remount } = await removeHeld(user, {
      max: 100,
      names: ["STRIPE_KEY"],
      roleStore: undefined,
    });
    state.secrets = [{ ...STRIPE, versionId: VERSION_2_ID }, OTHER, THIRD];
    const chosen = harness.auth.chosenSignIn();
    vi.spyOn(harness.auth, "chosenSignIn").mockReturnValue({
      ...chosen,
      userId: "user-next",
      accountGeneration: chosen.accountGeneration + 1,
    });

    remount();
    await environmentRow("STRIPE_KEY");
    expect(rowOf("STRIPE_KEY").textContent).not.toContain("Removing");
    held[0]();
    await settled(harness);
    await drawn();

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(rowAlert("STRIPE_KEY")).toBeNull();
  });

  it("sends nothing more once its sign-in has ended", async () => {
    const user = userEvent.setup();
    const mounted = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 1,
      roleStore: undefined,
    });
    const signIn = controlTeamSignIn(mounted.harness);
    mounted.remount();
    await environmentRow("STRIPE_KEY");
    await settled(mounted.harness);
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    const held = holdRemoves(mounted.harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    mounted.unmount();
    signIn.reenter();
    held[0]();
    await settled(mounted.harness);

    expect(held).toHaveLength(1);
    expect(mounted.state.secrets.map((secret) => secret.name)).toEqual([
      "OTHER_KEY",
    ]);
  });

  it("sends nothing more when the page had lost edit rights before it went", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness, state, held, unmount } = await removeHeld(user, {
      max: 1,
      names: ["STRIPE_KEY", "OTHER_KEY"],
      roleStore,
    });

    setRoleUnknown(roleStore, true);
    unmount();
    held[0]();
    await settled(harness);

    expect(held).toHaveLength(1);
    expect(state.secrets.map((secret) => secret.name)).toEqual([
      "OTHER_KEY",
      "THIRD_KEY",
    ]);
  });
});

describe("a key the last run left", () => {
  /** STRIPE_KEY selected with why, as a run the server refused leaves it. */
  async function leaveStripe(user: UserEvent): Promise<MountedPage> {
    const mounted = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    mounted.state.removeOutcomes.set(STRIPE.secretId, { outcome: "not_found" });
    await tick(user, "STRIPE_KEY");
    await removeSelected(user);
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
    });
    await settled(mounted.harness);
    return mounted;
  }

  it("drops the line while it is sent again", async () => {
    const user = userEvent.setup();
    const { harness } = await leaveStripe(user);
    const held = holdRemoves(harness);

    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    expect(rowOf("STRIPE_KEY").textContent).toContain("Removing");
    expect(rowAlert("STRIPE_KEY")).toBeNull();
    held[0]();
    await settled(harness);
  });

  it("is cleared with the rest of the selection", async () => {
    const user = userEvent.setup();
    await leaveStripe(user);
    await tick(user, "OTHER_KEY");
    expect(selectedLine()).toBe("2 selected");

    await user.click(screen.getByRole("button", { name: "Clear" }));

    expect(selectedLine()).toBeNull();
    expect(rowAlert("STRIPE_KEY")).toBeNull();
  });

  it("is an ordinary row when it comes back after a list without it", async () => {
    const user = userEvent.setup();
    const { harness, state } = await leaveStripe(user);

    state.secrets = [OTHER];
    await act(() => pollList(harness));
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    state.secrets = [STRIPE, OTHER];
    await act(() => pollList(harness));
    await environmentRow("STRIPE_KEY");

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(rowAlert("STRIPE_KEY")).toBeNull();
  });
});

describe("the sent keys", () => {
  it("are unticked, a removed one the list can't be read again for included", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    state.plainListFailing = true;

    await removeSelected(user);
    await waitFor(() => {
      expect(removes(harness)).toHaveLength(1);
    });
    await settled(harness);
    await drawn();

    expect(rowOf("STRIPE_KEY").textContent).not.toContain("Removing");
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(selectedLine()).toBeNull();
    // The page's own read says that the list may be out of date.
    expect(screen.getByText(PERSONAL_SECRETS_READ_FAILED)).toBeTruthy();

    state.plainListFailing = false;
    await act(() => pollList(harness));
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
  });
});
