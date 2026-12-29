import "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  defaultScheduler,
  matchMutation,
  notifyManager,
  onlineManager,
  type MutationKey,
  type QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { environmentMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  controlTeamSignIn,
  deferTeamProfileRecordAnswer,
  mountPersonalProvidersThroughBoundary,
  mountVerifiedTeamProvidersPage,
  poolSource,
  teamProfileRecordHttpBoundary,
} from "./team-configuration-test-support";
import {
  accessibleName,
  handlers,
  openProfileEditor,
  openProfileMenu,
  profileRowSwitch,
  profileTriggerName,
  railButton,
} from "./team-providers-test-support";
import {
  ACCOUNT_01_ID,
  ACCOUNT_NAMES,
  AMBIGUOUS,
  AMBIGUOUS_WITH_REMOVED,
  ENTRY_ID,
  FOLDED_ID,
  GROK_ID,
  MEMBER_BEFORE_NAME_CHOICE,
  MEMBER_ID,
  ONE_ACCOUNT_SCENARIOS,
  oneAccountRecordList,
  REAL_SHAPE,
  RECORD_ITEM_REVISION,
  REMOVED_FOLDED,
  storedProfileRow,
  UNLINKED_GROK_ID,
} from "./team-one-account-record-test-support";

const SOLO_ID = "9e2b6c14-3f8a-4d75-a0e3-7c1d5b9f2a68";
const PICKED_COLOR = "#3b82f6";

/** Resolves once the write under `mutationKey` has run to its success or error. */
function writeSettled(
  queryClient: QueryClient,
  mutationKey: MutationKey,
): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        (event.action.type !== "success" && event.action.type !== "error") ||
        !matchMutation({ mutationKey }, event.mutation)
      )
        return;
      unsubscribe();
      resolve();
    });
  });
}

function itemPutBodies(environmentId: string): unknown[] {
  return teamProfileRecordHttpBoundary.calls
    .filter(
      (call) =>
        call.url.endsWith(
          `/api/v3/environments/${environmentId}/items/managed_profile`,
        ) && call.method === "PUT",
    )
    .map((call): unknown => JSON.parse(call.body ?? "null"));
}

function itemDeleteBodies(environmentId: string): unknown[] {
  return teamProfileRecordHttpBoundary.calls
    .filter(
      (call) =>
        call.url.endsWith(
          `/api/v3/environments/${environmentId}/items/managed_profile`,
        ) && call.method === "DELETE",
    )
    .map((call): unknown => JSON.parse(call.body ?? "null"));
}

function recordRemoveCalls(environmentId: string, profileId: string) {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) =>
      call.method === "POST" &&
      call.url.endsWith(
        `/api/v3/environments/${environmentId}/profile-records/${profileId}/remove`,
      ),
  );
}

function getCallCount(pathnameSuffix: string): number {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) =>
      call.method === "GET" &&
      new URL(call.url).pathname.endsWith(pathnameSuffix),
  ).length;
}

function seedSoloPersonalProfile(): void {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: oneAccountRecordList({
      profileId: SOLO_ID,
      name: "Solo",
      otherNames: [],
      aliasedIds: [],
    }),
  };
  teamProfileRecordHttpBoundary.items = {
    status: 200,
    body: {
      items: [
        storedProfileRow({
          profileId: SOLO_ID,
          name: "Solo",
          mergedInto: null,
          revision: 3,
          harnessId: "claude",
          needsLink: false,
        }),
      ],
    },
  };
}

async function openRemoveConfirmation(name: string): Promise<HTMLElement> {
  const editor = await openProfileEditor();
  await userEvent.click(
    within(editor).getByRole("button", { name: "Remove profile" }),
  );
  return screen.findByRole("dialog", { name: `Remove ${name}?` });
}

async function switchProfileOff(name: string): Promise<void> {
  openProfileMenu(profileTriggerName(name, false));
  await userEvent.click(profileRowSwitch(name));
}

async function recolorThroughManage(): Promise<void> {
  const dialog = await openProfileEditor();
  await userEvent.click(
    within(dialog).getByRole("button", { name: `Use color ${PICKED_COLOR}` }),
  );
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Save changes" }),
  );
}

async function renameThroughManage(name: string): Promise<void> {
  const dialog = await openProfileEditor();
  fireEvent.change(within(dialog).getByLabelText("Profile name"), {
    target: { value: name },
  });
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Save changes" }),
  );
}

/** Mounts the cloud-read Personal page and opens the shown provider's picker. */
async function openPersonalPicker(
  answer: typeof REAL_SHAPE,
  providerName: string,
): Promise<string[]> {
  teamProfileRecordHttpBoundary.list = { status: 200, body: answer.list };
  teamProfileRecordHttpBoundary.items = {
    status: 200,
    body: { items: answer.items },
  };
  const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await screen.findByRole("button", { name: /^Claude Code profile: / });
  if (providerName !== "Claude Code")
    await userEvent.click(railButton(providerName));
  await userEvent.click(
    await screen.findByRole("button", {
      name: new RegExp(`^${providerName} profile: `),
    }),
  );
  const menuItems = await screen.findAllByRole("menuitem");
  const names = menuItems.map(accessibleName);
  expect(names).toContain("Add a profile");
  return names.filter((name) => name !== "Add a profile");
}

/** The stored value of a profile as a released reader writes it back. */
function releasedProfileValue(change: {
  readonly name: string;
  readonly color: string | null;
  readonly enabled: boolean;
}) {
  return {
    ...change,
    harnessId: "claude",
    accountIdentity: null,
    needsLink: false,
  };
}

describe("EnvironmentProviderSource with one account record", () => {
  it("keeps Kiro account creation out of synced Personal profiles", async () => {
    teamProfileRecordHttpBoundary.list = { status: 200, body: REAL_SHAPE.list };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: REAL_SHAPE.items },
    };
    const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: /^Claude Code profile: / });
    await userEvent.click(railButton("Kiro"));
    await userEvent.click(
      await screen.findByRole("tab", { name: "Profiles & Limits" }),
    );
    await screen.findByText("No profiles yet");
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
  });

  it.each(ONE_ACCOUNT_SCENARIOS)(
    "lists one Personal row for $record",
    async ({ items, list, rowName }) => {
      teamProfileRecordHttpBoundary.list = { status: 200, body: list };
      teamProfileRecordHttpBoundary.items = { status: 200, body: { items } };
      const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: /^Claude Code profile: / }),
      );

      expect(
        await screen.findAllByRole("menuitem", { name: rowName }),
      ).toHaveLength(1);
    },
  );

  it.each([
    { answer: "is off", list: { status: 200, body: { enabled: false } } },
    { answer: "can't be read", list: { status: 503, body: null } },
  ])(
    "keeps Personal's rows as listed when the record list $answer",
    async ({ list }) => {
      teamProfileRecordHttpBoundary.list = list;
      teamProfileRecordHttpBoundary.items = {
        status: 200,
        body: { items: MEMBER_BEFORE_NAME_CHOICE.items },
      };
      const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: /^Claude Code profile: / }),
      );

      const names = (await screen.findAllByRole("menuitem")).map(
        accessibleName,
      );
      expect(names).toContain("Add a profile");
      expect(names.filter((name) => name !== "Add a profile")).toEqual([
        "EntryName",
        "FoldedName",
      ]);
      expect(screen.queryByText(/Couldn't read /)).toBeNull();
    },
  );

  it.each([
    {
      action: "switches off",
      mutationKey: environmentMutationKeys.providersSetEnabled(),
      act: () => switchProfileOff("Chosen"),
      value: releasedProfileValue({
        name: "Chosen",
        color: null,
        enabled: false,
      }),
    },
    {
      action: "recolors",
      mutationKey: environmentMutationKeys.providersSetColor(),
      act: recolorThroughManage,
      value: releasedProfileValue({
        name: "Chosen",
        color: PICKED_COLOR,
        enabled: true,
      }),
    },
  ])(
    "$action a folded member's record through its family entry's item",
    async ({ mutationKey, act, value }) => {
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: oneAccountRecordList({
          profileId: MEMBER_ID,
          name: "Chosen",
          otherNames: [],
          aliasedIds: [ENTRY_ID, FOLDED_ID],
        }),
      };
      teamProfileRecordHttpBoundary.items = {
        status: 200,
        body: {
          items: [
            storedProfileRow({
              profileId: ENTRY_ID,
              name: "Chosen",
              mergedInto: null,
              revision: 7,
              harnessId: "claude",
              needsLink: false,
            }),
            storedProfileRow({
              profileId: MEMBER_ID,
              name: "MemberOwn",
              mergedInto: ENTRY_ID,
              revision: 1,
              harnessId: "claude",
              needsLink: false,
            }),
            storedProfileRow({
              profileId: FOLDED_ID,
              name: "Chosen",
              mergedInto: null,
              revision: 2,
              harnessId: "claude",
              needsLink: false,
            }),
          ],
        },
      };
      const harness = mountVerifiedTeamProvidersPage(
        poolSource("editor"),
        handlers(() => []),
        null,
      );
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", {
        name: profileTriggerName("Chosen", false),
      });
      const settled = writeSettled(harness.queryClient, mutationKey);

      await act();
      await settled;

      expect(itemPutBodies("env-a")).toEqual([
        {
          key: `claude:${ENTRY_ID}`,
          os: null,
          value,
          revision: 7,
          upload: null,
        },
      ]);
      expect(toast.error).not.toHaveBeenCalledWith(
        "This connection changed. Refresh and try again.",
      );
    },
  );

  it.each([
    {
      write: "Personal's switch",
      mutationKey: environmentMutationKeys.configurationItemsPut(),
      act: () => switchProfileOff("Solo"),
      body: {
        key: `claude:${SOLO_ID}`,
        os: null,
        value: {
          name: "Solo",
          color: null,
          harnessId: "claude",
          accountIdentity: null,
          needsLink: false,
          enabled: false,
        },
        revision: 3,
        upload: null,
      },
    },
    {
      write: "Personal's rename",
      mutationKey: environmentMutationKeys.configurationItemsPut(),
      act: () => renameThroughManage("Renamed"),
      body: {
        key: `claude:${SOLO_ID}`,
        os: null,
        value: {
          name: "Renamed",
          color: null,
          harnessId: "claude",
          accountIdentity: null,
          needsLink: false,
          enabled: true,
        },
        revision: 3,
        upload: null,
      },
    },
    {
      write: "Personal's colour change",
      mutationKey: environmentMutationKeys.configurationItemsPut(),
      act: recolorThroughManage,
      body: {
        key: `claude:${SOLO_ID}`,
        os: null,
        value: {
          name: "Solo",
          color: PICKED_COLOR,
          harnessId: "claude",
          accountIdentity: null,
          needsLink: false,
          enabled: true,
        },
        revision: 3,
        upload: null,
      },
    },
  ])(
    "sends $write without the item's server-owned fields",
    async ({ mutationKey, act, body }) => {
      seedSoloPersonalProfile();
      const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", {
        name: profileTriggerName("Solo", false),
      });
      const settled = writeSettled(harness.queryClient, mutationKey);

      await act();
      await settled;

      expect(itemPutBodies("env-personal")).toEqual([body]);
    },
  );

  it("lists each account the record list names once when a computer's offered ids are aliased to records with their own items", async () => {
    expect(await openPersonalPicker(REAL_SHAPE, "Claude Code")).toEqual(
      ACCOUNT_NAMES,
    );
  });

  it("Manage on that account writes the record's own item", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: REAL_SHAPE.list,
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: REAL_SHAPE.items },
    };
    const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: profileTriggerName("Account 01", false),
    });
    const settled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.configurationItemsPut(),
    );

    await renameThroughManage("Renamed");
    await settled;

    expect(itemPutBodies("env-personal")).toEqual([
      {
        key: `claude:${ACCOUNT_01_ID}`,
        os: null,
        value: releasedProfileValue({
          name: "Renamed",
          color: null,
          enabled: true,
        }),
        revision: RECORD_ITEM_REVISION,
        upload: null,
      },
    ]);
  });

  it("folds an environment-aliased Grok item and keeps the one with no record", async () => {
    expect(await openPersonalPicker(REAL_SHAPE, "Grok")).toEqual([
      "Grok account",
      "Unlinked grok",
    ]);
  });

  it("folds an id two records claim into neither", async () => {
    expect(await openPersonalPicker(AMBIGUOUS, "Claude Code")).toEqual([
      "Account X",
      "Account Y",
      "Shared id",
    ]);
  });

  it("lists no item of a removed account, whether offered under an old id or left under its own", async () => {
    expect(await openPersonalPicker(REMOVED_FOLDED, "Claude Code")).toEqual([
      "Account 02",
    ]);
  });

  it("keeps the row of an id that two computers' aliases give to a removed account and another", async () => {
    expect(
      await openPersonalPicker(AMBIGUOUS_WITH_REMOVED, "Claude Code"),
    ).toEqual(["Account L", "Mixed id", "Two removed"]);
  });

  it("removes an adopted Personal profile through its record action with Personal copy, handover, and rereads", async () => {
    seedSoloPersonalProfile();
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: SOLO_ID,
        harnessId: "claude",
        recordRevision: "2",
      },
    };
    const harness = mountPersonalProvidersThroughBoundary({
      ...handlers(() => []),
      "environment.readNow": () => ({ applied: true }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: profileTriggerName("Solo", false),
    });

    const confirmation = await openRemoveConfirmation("Solo");
    expect(
      within(confirmation).getByText(
        "Remove Solo from every list in Personal. Running work finishes first.",
      ),
    ).toBeTruthy();
    expect(within(confirmation).queryByText(/from the team/i)).toBeNull();

    const recordReadsBefore = getCallCount(
      "/api/v3/environments/env-personal/profile-records",
    );
    const itemReadsBefore = getCallCount(
      "/api/v3/environments/env-personal/items",
    );
    const settled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.providersRemove(),
    );

    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await settled;

    expect(recordRemoveCalls("env-personal", SOLO_ID)).toEqual([
      expect.objectContaining({
        method: "POST",
        hasBearerAuthorization: true,
        body: JSON.stringify({ harnessId: "claude" }),
      }),
    ]);
    expect(itemDeleteBodies("env-personal")).toEqual([]);
    expect(harness.paramsOf("environment.readNow")).toEqual([
      { environmentId: "env-personal" },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Remove Solo?" })).toBeNull();
      expect(
        getCallCount("/api/v3/environments/env-personal/profile-records"),
      ).toBeGreaterThan(recordReadsBefore);
      expect(
        getCallCount("/api/v3/environments/env-personal/items"),
      ).toBeGreaterThan(itemReadsBefore);
    });
  });

  it("removes a folded Personal member record through its live record id instead of the entry id", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: MEMBER_BEFORE_NAME_CHOICE.list,
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: MEMBER_BEFORE_NAME_CHOICE.items },
    };
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: MEMBER_ID,
        harnessId: "claude",
        recordRevision: "2",
      },
    };
    const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: profileTriggerName("EntryName", false),
    });

    const confirmation = await openRemoveConfirmation("EntryName");
    const settled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.providersRemove(),
    );
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await settled;

    expect(recordRemoveCalls("env-personal", MEMBER_ID)).toEqual([
      expect.objectContaining({
        method: "POST",
        hasBearerAuthorization: true,
        body: JSON.stringify({ harnessId: "claude" }),
      }),
    ]);
    expect(recordRemoveCalls("env-personal", ENTRY_ID)).toEqual([]);
    expect(itemDeleteBodies("env-personal")).toEqual([]);
  });

  it("routes adopted non-Claude Personal removal to profile-records and falls back to item delete with Personal copy for unadopted rows", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: REAL_SHAPE.list,
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: REAL_SHAPE.items },
    };
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: GROK_ID,
        harnessId: "grok",
        recordRevision: "2",
      },
    };
    const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: /^Claude Code profile: / });
    await userEvent.click(railButton("Grok"));
    await screen.findByRole("button", { name: "Grok profile: Grok account" });

    const adoptedConfirm = await openRemoveConfirmation("Grok account");
    expect(
      within(adoptedConfirm).getByText(
        "Remove Grok account from every list in Personal. Running work finishes first.",
      ),
    ).toBeTruthy();
    const recordSettled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.providersRemove(),
    );
    await userEvent.click(
      within(adoptedConfirm).getByRole("button", { name: "Remove" }),
    );
    await recordSettled;

    expect(recordRemoveCalls("env-personal", GROK_ID)).toEqual([
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ harnessId: "grok" }),
      }),
    ]);
    expect(itemDeleteBodies("env-personal")).toEqual([]);

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Remove Grok account?" }),
      ).toBeNull();
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Grok profile: Grok account" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Unlinked grok" }),
    );
    await screen.findByRole("button", { name: "Grok profile: Unlinked grok" });

    const unadoptedConfirm = await openRemoveConfirmation("Unlinked grok");
    expect(
      within(unadoptedConfirm).getByText("Remove this profile from Personal."),
    ).toBeTruthy();
    expect(within(unadoptedConfirm).queryByText(/from the team/i)).toBeNull();
    const itemSettled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.configurationItemsDelete(),
    );
    await userEvent.click(
      within(unadoptedConfirm).getByRole("button", { name: "Remove" }),
    );
    await itemSettled;

    expect(itemDeleteBodies("env-personal")).toEqual([
      {
        key: `grok:${UNLINKED_GROK_ID}`,
        os: null,
        revision: 1,
        upload: null,
      },
    ]);
    expect(recordRemoveCalls("env-personal", UNLINKED_GROK_ID)).toEqual([]);
  });

  it("sends one Personal record remove on two quick presses, keeps the dialog open on failure, and permits retry", async () => {
    seedSoloPersonalProfile();
    const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: profileTriggerName("Solo", false),
    });

    const confirmation = await openRemoveConfirmation("Solo");
    const removeButton = within(confirmation).getByRole("button", {
      name: "Remove",
    });
    const firstAnswer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = firstAnswer;
    const firstSettled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.providersRemove(),
    );

    const held: Array<() => void> = [];
    notifyManager.setScheduler((callback) => {
      held.push(callback);
    });
    try {
      act(() => {
        fireEvent.click(removeButton);
        fireEvent.click(removeButton);
      });
    } finally {
      notifyManager.setScheduler(defaultScheduler);
      act(() => {
        for (const callback of held) callback();
      });
    }

    await waitFor(() =>
      expect(recordRemoveCalls("env-personal", SOLO_ID)).toHaveLength(1),
    );
    firstAnswer.resolve({
      status: 500,
      body: { statusCode: 500, error: "private-remove-error-canary" },
    });
    await firstSettled;

    expect(recordRemoveCalls("env-personal", SOLO_ID)).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith("Couldn't remove profile.");
    expect(document.body.textContent).not.toContain(
      "private-remove-error-canary",
    );
    const retryDialog = screen.getByRole("dialog", { name: "Remove Solo?" });

    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: SOLO_ID,
        harnessId: "claude",
        recordRevision: "2",
      },
    };
    const retrySettled = writeSettled(
      harness.queryClient,
      environmentMutationKeys.providersRemove(),
    );
    await userEvent.click(
      within(retryDialog).getByRole("button", { name: "Remove" }),
    );
    await retrySettled;

    expect(recordRemoveCalls("env-personal", SOLO_ID)).toHaveLength(2);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Remove Solo?" })).toBeNull();
    });
  });

  it("sends a held Personal record remove to no one, and hands nothing to the computer, when sign-in switches before release", async () => {
    seedSoloPersonalProfile();
    const harness = mountPersonalProvidersThroughBoundary({
      ...handlers(() => []),
      "environment.readNow": () => ({ applied: true }),
    });
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    const signIn = controlTeamSignIn(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", {
      name: profileTriggerName("Solo", false),
    });

    const confirmation = await openRemoveConfirmation("Solo");
    onlineManager.setOnline(false);
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    signIn.switchTo("user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(recordRemoveCalls("env-personal", SOLO_ID)).toEqual([]);
    expect(harness.paramsOf("environment.readNow")).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
