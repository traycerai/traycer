import "./team-provider-profiles-test-support";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  matchMutation,
  type MutationKey,
  type QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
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
} from "./team-providers-test-support";
import {
  ENTRY_ID,
  FOLDED_ID,
  MEMBER_BEFORE_NAME_CHOICE,
  MEMBER_ID,
  ONE_ACCOUNT_SCENARIOS,
  oneAccountRecordList,
  storedProfileRow,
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

describe("TeamProviders with one account record", () => {
  it.each(ONE_ACCOUNT_SCENARIOS)(
    "lists one Personal row for $record",
    async ({ items, list, rowName }) => {
      teamProfileRecordHttpBoundary.list = { status: 200, body: list };
      teamProfileRecordHttpBoundary.items = { status: 200, body: { items } };
      const harness = mountPersonalProvidersThroughBoundary(handlers(() => []));
      render(<TeamProviders />, { wrapper: harness.Wrapper });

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
      render(<TeamProviders />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: /^Claude Code profile: / }),
      );

      expect(
        (await screen.findAllByRole("menuitem")).map(accessibleName),
      ).toEqual(["EntryName", "FoldedName"]);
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
            }),
            storedProfileRow({
              profileId: MEMBER_ID,
              name: "MemberOwn",
              mergedInto: ENTRY_ID,
              revision: 1,
            }),
            storedProfileRow({
              profileId: FOLDED_ID,
              name: "Chosen",
              mergedInto: null,
              revision: 2,
            }),
          ],
        },
      };
      const harness = mountVerifiedTeamProvidersPage(
        poolSource("editor"),
        handlers(() => []),
      );
      render(<TeamProviders />, { wrapper: harness.Wrapper });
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
      page: "personal",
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
      page: "personal",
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
      page: "personal",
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
    {
      write: "a team's switch",
      page: "team",
      mutationKey: environmentMutationKeys.providersSetEnabled(),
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
      write: "a team's colour change",
      page: "team",
      mutationKey: environmentMutationKeys.providersSetColor(),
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
    async ({ page, mutationKey, act, body }) => {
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
            }),
          ],
        },
      };
      const harness =
        page === "personal"
          ? mountPersonalProvidersThroughBoundary(handlers(() => []))
          : mountVerifiedTeamProvidersPage(
              poolSource("editor"),
              handlers(() => []),
            );
      render(<TeamProviders />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", {
        name: profileTriggerName("Solo", false),
      });
      const settled = writeSettled(harness.queryClient, mutationKey);

      await act();
      await settled;

      expect(
        itemPutBodies(page === "personal" ? "env-personal" : "env-a"),
      ).toEqual([body]);
    },
  );
});
