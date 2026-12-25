import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { onlineManager, type QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { PermissionsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";
import { BrowserAgentAccessGroup } from "@/components/settings/panels/browser-agent-access-group";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  configurationItem,
  controlTeamSignIn,
  mountSignedInTeamPage,
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamPageSignedIn,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

// Resolving a client for another host needs the app's host directory; the
// viewing-host logic above it stays real.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  setPhoneLayoutOnly(false);
});

const variable = (
  key: string,
  value: string,
  revision: number,
): EnvironmentConfigurationItem =>
  configurationItem({
    kind: "variable",
    key,
    os: "any",
    value: { value },
    revision,
  });

function headerDescription(): HTMLElement | null {
  const heading = screen.getByRole("heading", { level: 1 });
  const header = heading.closest("header");
  if (header === null) throw new Error("page heading has no header");
  return (
    Array.from(header.querySelectorAll("p")).find(
      (node) => node.dataset.testid !== "settings-phone-scope-line",
    ) ?? null
  );
}

function pageDescription(): HTMLElement {
  const paragraph = headerDescription();
  if (paragraph === null) throw new Error("page header has no description");
  return paragraph;
}

async function expectSkillsTitleAndReach(text: string): Promise<void> {
  const mark = await screen.findByRole("button", {
    name: "Instructions agents follow for a kind of task.",
  });
  expect(mark.closest("header")).not.toBeNull();
  await expectSentence(text, "Personal", false);
}

async function expectSentence(
  text: string,
  name: string,
  split: boolean,
): Promise<void> {
  await waitFor(() => {
    expect(pageDescription().textContent).toBe(text);
  });
  if (!split) return;
  const nameNode = within(pageDescription()).getByText(name);
  expect(nameNode.tagName).toBe("SPAN");
  expect(nameNode.className).toContain("truncate");
}

describe("Environment page subtitles", () => {
  const environments = {
    environments: [
      {
        environmentId: "env-a",
        ownerKind: "organization" as const,
        ownerId: "team-a",
        roomId: "room-a",
        label: "Acme",
        effectiveRole: "editor" as const,
        kind: "team" as const,
        hostCount: 1,
        providerHandle: "handle-a",
      },
      {
        environmentId: "env-personal",
        ownerKind: "user" as const,
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Personal",
        effectiveRole: "owner" as const,
        kind: "personal" as const,
        hostCount: 1,
        providerHandle: null,
      },
    ],
  };
  const handlers = {
    // Personal also checks the local computer, even with an empty registry.
    "environment.status": () =>
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
      }),
    "environment.list": () => environments,
    "environment.configuration.items": () => ({ items: [] }),
    "environment.host.list": () => ({ hosts: [] }),
    "environment.plans.list": () => ({ plans: [] }),
    "environment.members": () => ({
      members: [],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
  } as const;

  it.each([
    {
      pageName: "Providers",
      page: <EnvironmentProviderSource key="p" />,
      team: "in Acme · no hosts yet",
      personal: "in Personal · no hosts yet",
      teamSplit: false,
      personalSplit: false,
    },
    {
      pageName: "Permissions",
      page: <PermissionsSettingsPanel key="x" />,
      team: "What agents may do without asking, on every host running Acme.",
      personal:
        "What your agents may do without asking, on every computer and sandbox running Personal.",
      teamSplit: false,
      personalSplit: false,
    },
    {
      pageName: "Variables & shells",
      page: <ShellSettingsPanel key="v" />,
      team: "in Acme · no hosts yet",
      personal: "in Personal · no hosts yet",
      teamSplit: false,
      personalSplit: false,
    },
  ])(
    "$pageName names its configuration",
    async ({ pageName, page, team, personal, teamSplit, personalSplit }) => {
      const mount = (
        source: Parameters<typeof mountTeamPage>[0],
        pageHandlers: Parameters<typeof mountTeamPage>[1],
      ) =>
        pageName === "Permissions"
          ? mountVerifiedTeamProvidersPage(source, pageHandlers, null)
          : mountTeamPage(source, pageHandlers);
      const teamHarness = mount(poolSource("editor"), handlers);
      render(page, { wrapper: teamHarness.Wrapper });
      await expectSentence(team, "Acme", teamSplit);
      cleanup();
      resetTeamPageHarness();
      const harness = mount(personalPoolSource(), handlers);
      render(page, { wrapper: harness.Wrapper });
      await expectSentence(personal, "Personal", personalSplit);
    },
  );

  it("Skills says what skills are in a mark beside its title, and shows its reach line", async () => {
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    const harness = mountSignedInTeamPage(personalPoolSource(), handlers);
    vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
      hosts: [],
    });
    await teamPageSignedIn();
    render(<SkillsSettingsPage />, { wrapper: harness.Wrapper });
    await expectSkillsTitleAndReach("in Personal · no hosts yet");
  });

  it.each([
    {
      pageTitle: "Permissions",
      section: "permissions",
      page: <PermissionsSettingsPanel key="permissions" />,
      source: poolSource("editor"),
      pick: { kind: "team", environmentId: "env-a" },
      environmentName: "Acme",
      sentence:
        "What agents may do without asking, on every host running Acme.",
    },
    {
      pageTitle: "Variables & shells",
      section: "shell",
      page: <ShellSettingsPanel key="variables-shells" />,
      source: poolSource("editor"),
      pick: { kind: "team", environmentId: "env-a" },
      environmentName: "Acme",
      sentence: "in Acme · no hosts yet",
    },
  ] as const)(
    "$pageTitle · $environmentName shows its environment once in the phone caption",
    async ({
      pageTitle,
      section,
      page,
      source,
      pick,
      environmentName,
      sentence,
    }) => {
      useSettingsEnvironmentPickStore.setState({
        pick,
      });
      setPhoneLayoutOnly(true);
      const mount = (
        source: Parameters<typeof mountTeamPage>[0],
        pageHandlers: Parameters<typeof mountTeamPage>[1],
      ) =>
        pageTitle === "Permissions"
          ? mountVerifiedTeamProvidersPage(source, pageHandlers, null)
          : mountTeamPage(source, pageHandlers);
      const harness = mount(source, handlers);
      render(
        <SettingsSectionContext value={section}>{page}</SettingsSectionContext>,
        { wrapper: harness.Wrapper },
      );

      const scopeLine = await screen.findByTestId("settings-phone-scope-line");
      await waitFor(() => {
        expect(scopeLine.textContent).toBe(environmentName);
        expect(pageDescription().textContent).toBe(sentence);
      });
      const heading = screen.getByRole("heading", {
        level: 1,
        name: pageTitle,
      });
      const header = heading.closest("header");
      if (header === null) throw new Error("page heading has no header");
      const namePattern = new RegExp(environmentName, "g");
      const descriptionCount =
        headerDescription()?.textContent.match(namePattern)?.length ?? 0;
      const headerCount = header.textContent.match(namePattern)?.length ?? 0;
      expect(headerCount - descriptionCount).toBe(1);
    },
  );
});

describe("A team's Model routing for somebody who can't change it", () => {
  it.each([
    ["a phone, where no sidebar says it", true],
    ["a desktop, beside the sidebar that says it", false],
  ])("on %s", async (_name, phone) => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    setPhoneLayoutOnly(phone);
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.configuration.items": () => ({ items: [] }),
    });
    render(
      <TooltipProvider>
        <FallbackSettingsPanel />
      </TooltipProvider>,
      { wrapper: harness.Wrapper },
    );

    expect(
      await screen.findByRole("switch", { name: "Model routing" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.queryByText(
        "This is set for your whole team. You can look at it, but not change it.",
      ) !== null,
    ).toBe(phone);
  });
});

describe("A cloud page's failed read", () => {
  const environments = {
    environments: [
      {
        environmentId: "env-a",
        ownerKind: "organization" as const,
        ownerId: "team-a",
        roomId: "room-a",
        label: "Acme",
        effectiveRole: "admin" as const,
        kind: "team" as const,
        hostCount: 1,
        providerHandle: "handle-a",
      },
      {
        environmentId: "env-personal",
        ownerKind: "user" as const,
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Me",
        effectiveRole: "owner" as const,
        kind: "personal" as const,
        hostCount: 1,
        providerHandle: null,
      },
    ],
  };
  const failingHandlers = {
    "environment.list": () => environments,
    "environment.configuration.items": () => {
      throw new Error("host unavailable");
    },
    "environment.host.list": () => ({ hosts: [] }),
    "environment.plans.list": () => ({ plans: [] }),
    "environment.members": () => ({
      members: [],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
  } as const;

  it.each([
    ["a team", poolSource("editor"), "Acme"],
    ["Personal", personalPoolSource(), "Personal"],
  ])(
    "names %s and the page, and Retry reads again",
    async (_name, source, who) => {
      const harness = mountTeamPage(source, failingHandlers);
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      const failure = await screen.findByText(
        `Couldn't read ${who}'s providers.`,
      );
      const reads = harness.paramsOf("environment.configuration.items").length;
      await userEvent.click(
        within(failure.closest("p") ?? failure).getByRole("button", {
          name: "Retry",
        }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.items").length,
        ).toBeGreaterThan(reads);
      });
    },
  );

  it("names the team on the Browser agent access row, and Retry reads again", async () => {
    const harness = mountTeamPage(poolSource("editor"), failingHandlers);
    render(<BrowserAgentAccessGroup />, { wrapper: harness.Wrapper });

    const failure = await screen.findByText(
      "Couldn't read Acme's browser agent access.",
    );
    const reads = harness.paramsOf("environment.configuration.items").length;
    await userEvent.click(
      within(failure.closest("p") ?? failure).getByRole("button", {
        name: "Retry",
      }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(reads);
    });
  });
});

describe("A team variable save held before it is sent", () => {
  const SAVE_FAILED = "Couldn't save these settings.";
  const PUT = "environment.configuration.items.put";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The page with NODE_ENV edited and its save held offline, pressed by the signed-in account. */
  async function pressHeldSave() {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [variable("NODE_ENV", "production", 3)],
      }),
      [PUT]: () => ({ outcome: "saved", revision: 4 }),
      "environment.host.list": () => ({ hosts: [] }),
    });
    const signIn = controlTeamSignIn(harness);
    signIn.switchTo("user-me");
    const toastError = vi.spyOn(toast, "error");
    const view = render(<ShellSettingsPanel />, {
      wrapper: harness.Wrapper,
    });
    const field = await screen.findByLabelText("Value for NODE_ENV");
    await userEvent.type(field, "!");
    onlineManager.setOnline(false);
    fireEvent.blur(field);
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );
    return {
      harness,
      signIn,
      toastError,
      closeEditor: () => view.rerender(<div />),
    };
  }

  async function release(harness: { queryClient: QueryClient }) {
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  }

  it("says so on the page, and sends nothing, when the account signed in again before the release", async () => {
    const { harness, signIn, toastError } = await pressHeldSave();

    signIn.reenter();
    await release(harness);

    expect(toastError).toHaveBeenCalledWith(SAVE_FAILED);
    expect(screen.getAllByText(SAVE_FAILED).length).toBeGreaterThan(0);
    expect(harness.paramsOf(PUT)).toEqual([]);
  });

  it("tells the next account nothing, and sends nothing as them, when the window switched before the release", async () => {
    const { harness, signIn, toastError } = await pressHeldSave();

    signIn.switchTo("user-b");
    await release(harness);

    expect(toastError).not.toHaveBeenCalled();
    expect(screen.queryByText(SAVE_FAILED)).toBeNull();
    expect(harness.paramsOf(PUT)).toEqual([]);
  });

  it("tells nothing, and sends nothing, when the editor was closed before the release", async () => {
    const { harness, signIn, toastError, closeEditor } = await pressHeldSave();

    closeEditor();
    signIn.reenter();
    await release(harness);

    expect(toastError).not.toHaveBeenCalled();
    expect(harness.paramsOf(PUT)).toEqual([]);
  });

  it("takes the toast down when the editor closes after it was shown", async () => {
    const { harness, signIn, toastError, closeEditor } = await pressHeldSave();
    const dismiss = vi.spyOn(toast, "dismiss");
    signIn.reenter();
    await release(harness);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(SAVE_FAILED));
    const shown: unknown = toastError.mock.results[0]?.value;
    expect(dismiss).not.toHaveBeenCalledWith(shown);

    closeEditor();

    expect(dismiss).toHaveBeenCalledWith(shown);
  });
});
