import "./team-provider-profiles-test-support";
import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import {
  drawnFromNow,
  RecordCommits,
} from "@/hooks/environment/__tests__/drawn-from-now";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  deferTeamProfileRecordAnswer,
  mountPersonalProvidersThroughBoundary,
  mountTeamPageThroughBoundary,
  registerBorrowableRemoteSession,
  teamLoginStartedAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamAwaitLoginWireAnswer,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { reachableHost } from "./mcp-skills-test-support";
import { colourWrites } from "./team-provider-sign-in-test-support";
import {
  handlers,
  openProfileEditor,
  openProfileMenu,
  personalClaudeSignInHandlers,
  profileTriggerName,
  teamProfile,
} from "./team-providers-test-support";

function mountPersonalPage(
  hostHandlers: MockHandlerMap<HostRpcRegistry>,
): TeamPageHarness {
  const harness = mountPersonalProvidersThroughBoundary(hostHandlers);
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  render(
    <RecordCommits>
      <harness.Wrapper>
        <PersonalPageFrame section="providers">
          <ProvidersSettingsPanel />
        </PersonalPageFrame>
      </harness.Wrapper>
    </RecordCommits>,
  );
  return harness;
}

function workProfile(revision: number, enabled: boolean) {
  return teamProfile({
    key: "claude:prof-1",
    name: "Work",
    revision,
    enabled,
    accountIdentity: "Work label",
  });
}

function account(key: string, name: string, revision: number) {
  return teamProfile({
    key,
    name,
    revision,
    enabled: true,
    accountIdentity: null,
  });
}

/** The Personal page on a service that saves, and holds the list read after it. */
function mountWithHeldReread(
  listed: readonly EnvironmentConfigurationItem[],
  saved: readonly EnvironmentConfigurationItem[],
) {
  const reread = Promise.withResolvers<void>();
  const service = { items: listed };
  const save = (request: { readonly revision: number | null }) => {
    service.items = saved;
    return { outcome: "saved" as const, revision: (request.revision ?? 0) + 1 };
  };
  const harness = mountPersonalPage({
    ...handlers(() => [...listed]),
    "environment.configuration.items": async () => {
      const { items } = service;
      if (items !== listed) await reread.promise;
      return { items: [...items] };
    },
    "environment.configuration.items.put": save,
    "environment.configuration.items.delete": save,
  });
  return { harness, service, answerReread: () => reread.resolve() };
}

async function saveNameAs(name: string): Promise<void> {
  const editor = await openProfileEditor();
  const field = within(editor).getByLabelText("Profile name");
  await userEvent.clear(field);
  await userEvent.type(field, name);
  await userEvent.click(
    within(editor).getByRole("button", { name: "Save changes" }),
  );
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}

async function pickProfile(shown: string, next: string): Promise<void> {
  openProfileMenu(profileTriggerName(shown, false));
  await userEvent.click(
    await screen.findByRole("menuitem", { name: new RegExp(`^${next}`) }),
  );
  await screen.findByRole("button", { name: profileTriggerName(next, false) });
}

/** "dialog" while one is open, else the account in the picker, and the ones it lists while it's open. */
function readPicker(): string {
  if (document.querySelector('[role="dialog"]') !== null) return "dialog";
  return [
    ...Array.from(
      document.querySelectorAll('[aria-label^="Claude Code profile:"]'),
      (trigger) => trigger.getAttribute("aria-label"),
    ),
    ...Array.from(
      document.querySelectorAll('[role="menuitem"]'),
      (listed) => listed.textContent,
    ),
  ].join();
}

describe("a Personal profile's one dialog", () => {
  it("closes the editor for Switch account and opens Add a profile", async () => {
    mountPersonalPage(handlers(() => [workProfile(4, true)]));
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();

    await userEvent.click(
      within(editor).getByRole("button", { name: "Switch account" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Add a profile" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  });

  it("keeps a typed name across the agents switch and saves it at the new revision", async () => {
    let current = workProfile(4, true);
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, false);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    const name = within(editor).getByLabelText("Profile name");
    await userEvent.clear(name);
    await userEvent.type(name, "Desk");
    const agents = within(editor).getByRole("switch", {
      name: "Allow agents to use Work",
    });

    await userEvent.click(agents);
    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("false");
      expect(agents).toHaveProperty("disabled", false);
    });
    expect(name).toHaveProperty("value", "Desk");
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );

    const value = {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "Work label",
      needsLink: false,
      enabled: false,
    };
    const write = {
      environmentId: "env-personal",
      kind: "managed_profile",
      key: "claude:prof-1",
      os: null,
      from: null,
    };
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        { ...write, value, revision: 4 },
        { ...write, value: { ...value, name: "Desk" }, revision: 5 },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    });
    expect(screen.queryByText(/Changed by/)).toBeNull();
  });

  it("holds Save after the agents switch until the list shows the new revision", async () => {
    let current = workProfile(4, true);
    const reread = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items": async () => {
        if (current.revision !== 4) await reread.promise;
        return { items: [current] };
      },
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, false);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const readsBefore = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    const editor = await openProfileEditor();
    await userEvent.type(
      within(editor).getByLabelText("Profile name"),
      " desk",
    );
    const save = within(editor).getByRole("button", { name: "Save changes" });
    expect(save).toHaveProperty("disabled", false);

    await userEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBefore);
    });
    expect(save).toHaveProperty("disabled", true);

    reread.resolve();
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
  });

  it("sends a second switch press while another computer still owes its read", async () => {
    let current = workProfile(4, true);
    const slowAnswer = Promise.withResolvers<string>();
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items.put": () => {
        const revision = current.revision + 1;
        current = workProfile(revision, revision !== 5);
        return { outcome: "saved", revision };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    const agents = within(editor).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    const save = within(editor).getByRole("button", { name: "Save changes" });
    await userEvent.type(
      within(editor).getByLabelText("Profile name"),
      " desk",
    );
    // Every save has it read again: the item list, under another computer.
    const slowRead = new QueryObserver(harness.queryClient, {
      queryKey: hostQueryKeys.method<
        HostRpcRegistry,
        "environment.configuration.items"
      >("slow-host", "environment.configuration.items", {
        environmentId: "env-personal",
      }),
      queryFn: () => slowAnswer.promise,
      initialData: "known",
      staleTime: Infinity,
    });
    onTestFinished(slowRead.subscribe(() => undefined));

    await userEvent.click(agents);
    expect(agents.getAttribute("aria-checked")).toBe("false");
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
    await userEvent.click(agents);
    expect(agents.getAttribute("aria-checked")).toBe("true");

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([{ revision: 4 }, { revision: 5 }]);
    });
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
    expect(agents.getAttribute("aria-checked")).toBe("true");
    expect(slowRead.getCurrentResult().isFetching).toBe(true);
  });

  it("moves a pressed switch once, whichever draws first, the list or the row", async () => {
    let current = workProfile(4, true);
    const rereadAnswer = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...handlers(() => [current]),
      "environment.configuration.items": async () => {
        const items = [current];
        if (current.revision > 4) await rereadAnswer.promise;
        return { items };
      },
      "environment.configuration.items.put": () => {
        current = workProfile(5, false);
        return { outcome: "saved", revision: 5 };
      },
    });
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    const agents = within(editor).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    await userEvent.type(
      within(editor).getByLabelText("Profile name"),
      " desk",
    );
    const replaced: (string | null)[] = [];
    const drawn = new MutationObserver((changes) => {
      replaced.push(...changes.map((change) => change.oldValue));
    });
    drawn.observe(agents, {
      attributeFilter: ["aria-checked"],
      attributeOldValue: true,
    });
    onTestFinished(() => drawn.disconnect());
    const reads = harness.paramsOf("environment.configuration.items").length;

    await userEvent.click(agents);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(reads);
    });
    rereadAnswer.resolve();
    // Freed by the render that hands the switch back to the list.
    await waitFor(() => {
      expect(
        within(editor).getByRole("button", { name: "Save changes" }),
      ).toHaveProperty("disabled", false);
    });
    expect(agents.getAttribute("aria-checked")).toBe("false");
    expect(replaced).toEqual(["true"]);
  });

  it("shows a saved name as the dialog closes, until the list shows a later one", async () => {
    const { harness, service, answerReread } = mountWithHeldReread(
      [account("claude:prof-1", "Work", 4)],
      [account("claude:prof-1", "Desk", 5)],
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const drawn = drawnFromNow(readPicker);

    await saveNameAs("Desk");
    expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
    service.items = [account("claude:prof-1", "Lab", 6)];
    answerReread();
    await harness.queryClient.invalidateQueries();
    await screen.findByRole("button", {
      name: profileTriggerName("Lab", false),
    });

    expect(drawn).toEqual([
      profileTriggerName("Work", false),
      "dialog",
      profileTriggerName("Desk", false),
      profileTriggerName("Lab", false),
    ]);
  });

  it("keeps each saved name until the list has that profile's save, and saves over it", async () => {
    const { harness, service, answerReread } = mountWithHeldReread(
      [
        account("claude:prof-1", "Work", 4),
        account("claude:prof-2", "Home", 7),
      ],
      [
        account("claude:prof-1", "Desk", 5),
        account("claude:prof-2", "Home", 7),
      ],
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const drawn = drawnFromNow(readPicker);

    await saveNameAs("Desk");
    await pickProfile("Desk", "Home");
    await saveNameAs("Study");
    await pickProfile("Study", "Desk");
    await saveNameAs("Lab");
    expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
    answerReread();
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    service.items = [
      account("claude:prof-1", "Attic", 7),
      account("claude:prof-2", "Home", 7),
    ];
    await harness.queryClient.invalidateQueries();
    await screen.findByRole("button", {
      name: profileTriggerName("Attic", false),
    });
    openProfileMenu(profileTriggerName("Attic", false));
    await screen.findByRole("menuitem", { name: /^Study/ });

    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      { key: "claude:prof-1", revision: 4, value: { name: "Desk" } },
      { key: "claude:prof-2", revision: 7, value: { name: "Study" } },
      { key: "claude:prof-1", revision: 5, value: { name: "Lab" } },
    ]);
    expect(drawn).toEqual([
      profileTriggerName("Work", false),
      "dialog",
      profileTriggerName("Desk", false),
      `${profileTriggerName("Desk", false)},Desk,Home,Add a profile`,
      `${profileTriggerName("Home", false)},Desk,Home,Add a profile`,
      profileTriggerName("Home", false),
      "dialog",
      profileTriggerName("Study", false),
      `${profileTriggerName("Study", false)},Desk,Study,Add a profile`,
      `${profileTriggerName("Desk", false)},Desk,Study,Add a profile`,
      profileTriggerName("Desk", false),
      "dialog",
      profileTriggerName("Lab", false),
      profileTriggerName("Attic", false),
      `${profileTriggerName("Attic", false)},Attic,Study,Add a profile`,
    ]);
  });

  it("switches a profile over a name saved a moment before, with the list still to answer", async () => {
    const { harness } = mountWithHeldReread(
      [account("claude:prof-1", "Work", 4)],
      [account("claude:prof-1", "Desk", 5)],
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    await saveNameAs("Desk");

    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Desk" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([
        { revision: 4, value: { name: "Desk", enabled: true } },
        { revision: 5, value: { name: "Desk", enabled: false } },
      ]);
    });
  });

  it.each([
    {
      refresh: "replaces the read",
      again: (queries: QueryClient) => queries.invalidateQueries(),
    },
    {
      refresh: "cancels the read first",
      again: (queries: QueryClient) =>
        queries.cancelQueries().then(() => queries.invalidateQueries()),
    },
  ])(
    "keeps a removal open until the list is without the profile, when a refresh $refresh",
    async ({ again }) => {
      const home = account("claude:prof-2", "Home", 1);
      const { harness, answerReread } = mountWithHeldReread(
        [account("claude:prof-1", "Work", 4), home],
        [home],
      );
      await screen.findByRole("button", {
        name: profileTriggerName("Work", false),
      });
      const drawn = drawnFromNow(readPicker);

      const editor = await openProfileEditor();
      await userEvent.click(
        within(editor).getByRole("button", { name: "Remove profile" }),
      );
      const confirm = await screen.findByRole("dialog", {
        name: "Remove Work?",
      });
      await userEvent.click(
        within(confirm).getByRole("button", { name: "Remove" }),
      );
      await waitFor(() => {
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      const listReads = () =>
        harness.paramsOf("environment.configuration.items").length;
      const readsBefore = listReads();
      void again(harness.queryClient);
      await waitFor(() => {
        expect(listReads()).toBeGreaterThan(readsBefore);
      });
      answerReread();
      await screen.findByRole("button", {
        name: profileTriggerName("Home", false),
      });

      expect(drawn).toEqual([
        profileTriggerName("Work", false),
        "dialog",
        // Edit closes before the removal confirmation opens; after Remove, Work never returns.
        profileTriggerName("Work", false),
        "dialog",
        profileTriggerName("Home", false),
      ]);
    },
  );

  it("leaves the next profile's editor open when a removal's last read answers", async () => {
    const home = account("claude:prof-2", "Home", 1);
    const { harness, answerReread } = mountWithHeldReread(
      [account("claude:prof-1", "Work", 4), home],
      [home],
    );
    answerReread();
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Remove profile" }),
    );
    const confirm = await screen.findByRole("dialog", { name: "Remove Work?" });
    const records = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = records;
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Remove" }),
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Home", false),
    });
    const next = await openProfileEditor();
    expect(harness.queryClient.isFetching()).toBeGreaterThan(0);

    records.resolve(teamProfileRecordHttpBoundary.list);
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBe(next);
  });

  it("shows the switch's result in the list when the sign-in closed before the write answered", async () => {
    registerBorrowableRemoteSession(reachableHost.hostId);
    let current = workProfile(4, true);
    const answer = Promise.withResolvers<void>();
    const harness = mountPersonalPage({
      ...personalClaudeSignInHandlers(
        [{ hostId: reachableHost.hostId, hostLabel: "Desktop" }],
        {
          "providers.startLogin": () => teamLoginStartedAnswer(),
          "providers.awaitLogin": () =>
            new Promise<TeamAwaitLoginWireAnswer>(() => {}),
        },
      ),
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.configuration.items.put": async () => {
        await answer.promise;
        current = workProfile(5, false);
        return { outcome: "saved", revision: 5 };
      },
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Work",
    });
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
    });
    await userEvent.click(
      within(dialog).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel sign-in" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    answer.resolve();

    const editor = await openProfileEditor();
    await waitFor(() => {
      expect(
        within(editor)
          .getByRole("switch", { name: "Allow agents to use Work" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
  });

  it("signs in again inside a held dialog named for the profile", async () => {
    registerBorrowableRemoteSession(reachableHost.hostId);
    const harness = mountPersonalPage(
      personalClaudeSignInHandlers(
        [{ hostId: reachableHost.hostId, hostLabel: "Desktop" }],
        {
          "providers.startLogin": () => teamLoginStartedAnswer(),
          "providers.awaitLogin": () =>
            new Promise<TeamAwaitLoginWireAnswer>(() => {}),
        },
      ),
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in again" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Work",
    });
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
    });
    expect(within(dialog).getByLabelText("Profile name")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      within(dialog).getByRole("switch", { name: "Allow agents to use Work" }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    expect(document.activeElement).toBe(dialog);
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Sign in to Work" })).toBe(
      dialog,
    );
  });
});

describe("a team profile's Edit profile dialog", () => {
  it("switches agents off for the opened profile and offers no sign-in", async () => {
    const records = [
      { profileId: "team-first", name: "Team first" },
      { profileId: "team-opened", name: "Team opened" },
    ];
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody(
        records.map(({ profileId, name }) =>
          teamProfileRecord({
            profileId,
            name,
            harnessId: "claude",
            readerLabel: "live",
            kind: "oauth_code",
          }),
        ),
      ),
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: records.map(({ profileId, name }) =>
          configurationItem({
            kind: "managed_profile",
            key: `claude:${profileId}`,
            value: {
              name,
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          }),
        ),
      },
    };
    teamProfileRecordHttpBoundary.itemWriteStatus = 204;
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    render(
      <RecordCommits>
        <harness.Wrapper>
          <EnvironmentProviderSource />
        </harness.Wrapper>
      </RecordCommits>,
    );
    await screen.findByRole("button", {
      name: profileTriggerName("Team first", false),
    });
    openProfileMenu(profileTriggerName("Team first", false));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /Team opened/ }),
    );
    const editor = await openProfileEditor();
    expect(
      within(editor).queryByRole("button", { name: "Sign in again" }),
    ).toBeNull();

    await userEvent.click(
      within(editor).getByRole("switch", {
        name: "Allow agents to use Team opened",
      }),
    );

    await waitFor(() => {
      const bodies = colourWrites().map((call): unknown =>
        JSON.parse(call.body ?? "null"),
      );
      expect(bodies).toMatchObject([
        { key: "claude:team-opened", revision: 1, value: { enabled: false } },
      ]);
    });
  });
});
