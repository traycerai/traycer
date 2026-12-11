import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  EnvironmentConfigurationSkillImportResponse,
  EnvironmentConfigurationSkillsListResponseV11,
  EnvironmentSkillV11,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { ProviderSkill } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import {
  EnvironmentProviderSkillsTab,
  EnvironmentSkillsPage,
} from "@/components/settings/environment/environment-skills";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostPlaceKey,
  hostSkill,
  nativeScopeTargets,
  negotiateMethods,
  negotiateMethodsOn,
  projectScopedProviderState,
  providerState,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamHostBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
// The ambient host binding is what the viewing-host binding re-provides.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));
const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);
// The detail dialog reads SKILL.md off disk: the bytes are read again only
// when the dialog's dependencies move, as a query keyed on them is.
const skillFile = vi.hoisted(() => ({
  text: "---\nname: review\n---\n\n# Use\n",
}));
vi.mock("@/hooks/workspace/use-read-file-query", async () => {
  const react = await import("react");
  return {
    useWorkspaceReadFile: (
      _client: unknown,
      _directory: string,
      _file: string,
      dependencies: readonly unknown[],
    ) => {
      const key = JSON.stringify(dependencies);
      const read = react.useRef<{ key: string; content: string } | null>(null);
      if (read.current === null || read.current.key !== key)
        read.current = { key, content: skillFile.text };
      return {
        data: { content: read.current.content, truncated: false, error: null },
        isPending: false,
        isError: false,
        error: null,
      };
    },
  };
});
vi.mock("@/components/settings/panels/use-provider-native-scope", async () => {
  const support = await import("./mcp-skills-test-support");
  return { useProviderNativeScope: support.nativeScopeFor };
});
const navigation = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string): void => {
    navigation.opened.push(section);
  },
}));

afterEach(() => {
  skillFile.text = "---\nname: review\n---\n\n# Use\n";
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  navigation.opened = [];
  nativeScopeTargets.current = [];
  redialRemoteSessionsFor.mockReset();
});

/** The providers of the viewing host that list skills, in rail order. */
const CAPABLE: readonly ProviderId[] = [
  "codex",
  "claude-code",
  "opencode",
  "traycer",
  "openrouter",
  "huggingface",
];

const LIST = { major: 1, minor: 0 };
const LIST_V11 = { major: 1, minor: 1 };
const BASE_METHODS = {
  "environment.configuration.skills.list": LIST_V11,
  "environment.configuration.skills.remove": LIST,
  "providers.nativeMutate": { major: 1, minor: 3 },
} as const;
const SWITCHES = {
  ...BASE_METHODS,
  "environment.configuration.skills.setProviders": LIST,
} as const;

const REVIEW: EnvironmentSkillV11 = {
  name: "review",
  description: "Review a change.",
  origin: "room",
  edited: false,
  offFor: [],
  policy: "evolve",
  version: null,
  updateAvailable: false,
  upstream: null,
};
const BUILT_IN: EnvironmentSkillV11 = {
  name: "find-skills",
  description: "Discover skills.",
  origin: "bundled",
  edited: false,
  offFor: [],
  policy: "auto-update",
  version: "1.0.0",
  updateAvailable: false,
  upstream: null,
};

function handlers(options: {
  readonly list: EnvironmentConfigurationSkillsListResponseV11;
  /** What the viewing host lists for a provider by itself. */
  readonly hostSkills: readonly ProviderSkill[];
}): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.configuration.skills.list": () => options.list,
    "environment.configuration.skills.remove": () => ({
      outcome: "removed" as const,
      reason: null,
    }),
    "environment.configuration.skills.setProviders": () => ({
      outcome: "saved" as const,
      revision: "rev-2",
      reason: null,
    }),
    "providers.nativeMutate": () => ({
      result: { ok: true, kind: "skills", skills: [] },
    }),
    "environment.host.list": () => ({ hosts: [reachableHost] }),
    "environment.list": () => teamEnvironments,
    "providers.list": (request) =>
      request.native === null
        ? {
            providers: CAPABLE.map((id) =>
              providerState(id, { mcp: false, skills: true }),
            ),
            native: null,
          }
        : {
            providers: [],
            native: {
              ok: true as const,
              kind: "skills" as const,
              skills: [...options.hostSkills],
            },
          },
  };
}

function listed(
  skills: readonly EnvironmentSkillV11[],
  policyRevision: string | null,
): EnvironmentConfigurationSkillsListResponseV11 {
  return {
    outcome: "listed",
    revision: "rev-1",
    policyRevision,
    skills: [...skills],
    deletedBundled: [],
  };
}

function pageDescription(): HTMLElement {
  const heading = screen.getByRole("heading", { level: 1 });
  const header = heading.closest("header");
  if (header === null) throw new Error("page heading has no header");
  const paragraph = Array.from(header.querySelectorAll("p")).find(
    (node) => node.dataset.testid !== "settings-phone-scope-line",
  );
  if (paragraph === undefined) {
    throw new Error("page header has no description");
  }
  return paragraph;
}

async function expectIntroduction(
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

describe("The Skills page", () => {
  it("shows an uploaded skill without a remount", async () => {
    negotiateMethods({
      ...BASE_METHODS,
      "environment.configuration.skills.upload": LIST,
    });
    let uploaded = false;
    const base = handlers({
      list: listed([BUILT_IN], "pol-1"),
      hostSkills: [],
    });
    const harness = mountTeamPage(poolSource("editor"), {
      ...base,
      "environment.configuration.skills.list": () =>
        listed(uploaded ? [REVIEW, BUILT_IN] : [BUILT_IN], "pol-1"),
      "environment.configuration.skills.upload": () => {
        uploaded = true;
        return { outcome: "saved" as const, reason: null };
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const row = await screen.findByText("find-skills");
    const skillName = screen.getByLabelText("Skill name");
    const archive = screen.getByLabelText("Skill folder archive");
    const body = row.closest("[data-settings-panel-body]");
    expect(body).not.toBeNull();
    expect(body?.contains(skillName)).toBe(true);
    expect(body?.contains(archive)).toBe(true);
    expect(skillName.closest("header")).toBeNull();
    expect(skillName.closest("[role='dialog']")).toBeNull();
    expect(
      row.compareDocumentPosition(skillName) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      screen.getByText("Choose a .tar.gz skill folder, up to 32 MB."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a skill" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add skill" })).toBeNull();
    expect(
      screen.queryByRole("heading", { level: 3, name: "Skills" }),
    ).toBeNull();
    await userEvent.type(skillName, "review");
    await userEvent.upload(
      screen.getByLabelText("Skill folder archive"),
      new File([new Uint8Array([1, 2, 3, 4])], "review.tar.gz", {
        type: "application/gzip",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add a skill" }));

    expect(await screen.findByText("Review a change.")).toBeTruthy();
  });

  it("mounts a host switch beside the upload only once the host refuses it as not-served, and never names a host for the room's list", async () => {
    negotiateMethods({
      ...BASE_METHODS,
      "environment.configuration.skills.upload": LIST,
    });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([BUILT_IN], null), hostSkills: [] }),
      // Two eligible hosts, so a picker drawn here would have a switch in it.
      "environment.host.list": () => ({
        hosts: [
          reachableHost,
          { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
        ],
      }),
      "environment.configuration.skills.upload": () => ({
        outcome: "not_served" as const,
        reason: null,
      }),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    // The list comes from the room, so the page names no host for it.
    const skillName = await screen.findByLabelText("Skill name");
    expect(skillName.closest("[role='dialog']")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add skill" })).toBeNull();
    await userEvent.type(skillName, "review");
    expect(screen.queryByText(/as reported by/)).toBeNull();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);

    await userEvent.upload(
      screen.getByLabelText("Skill folder archive"),
      new File([new Uint8Array([1, 2, 3, 4])], "review.tar.gz", {
        type: "application/gzip",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add a skill" }));

    // The refusal is the one moment this page needs a host of its own: a
    // switch mounts and opens on the hosts it can switch to. (Its trigger is
    // aria-hidden while the list is open, so the options are what to read.)
    expect(await screen.findByRole("option", { name: "Studio" })).toBeTruthy();
    // Still the switch alone: the skills on screen came from the room, and
    // `as reported by <host>` was never true of them.
    expect(screen.queryByText(/as reported by/)).toBeNull();
  });

  describe("a skill's files that cannot be read", () => {
    async function openReview(
      nativeSkills: () => readonly ProviderSkill[],
    ): Promise<void> {
      negotiateMethods(BASE_METHODS);
      const base = handlers({
        list: listed([REVIEW], "pol-1"),
        hostSkills: [],
      });
      const harness = mountTeamPage(poolSource("editor"), {
        ...base,
        "providers.list": (request) => {
          if (request.native === null) {
            return {
              providers: CAPABLE.map((id) =>
                providerState(id, { mcp: false, skills: true }),
              ),
              native: null,
            };
          }
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "skills" as const,
              skills: [...nativeSkills()],
            },
          };
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findByText("review")).closest("li");
      if (row === null) throw new Error("no row for review");
      await userEvent.click(within(row).getByRole("button", { name: "Edit" }));
    }

    it("says the files could not be read when the read fails, and Retry opens the skill once it answers", async () => {
      let failing = true;
      await openReview(() => {
        if (failing) throw new Error("host unavailable");
        return [hostSkill("review", "managed")];
      });

      expect((await screen.findByRole("status")).textContent).toBe(
        "Couldn't read this skill's files.Retry",
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      failing = false;
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByRole("dialog")).toBeTruthy();
    });

    it("redials the computer the skill's files were read from when that read never reached it", async () => {
      const hostId = mockLocalHostEntry.hostId;
      mountTestSelectionAuthority({
        hosts: [
          { hostId, kind: "local", teamOwned: false, route: "relay" as const },
        ],
        localHostId: hostId,
        readyComputers: [hostId],
        pool: "disabled",
      });
      await openReview(() => {
        throw new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-skill",
          method: "providers.list",
          fatalDetails: null,
        });
      });

      expect((await screen.findByRole("status")).textContent).toBe(
        "Couldn't read this skill's files.Retry",
      );
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(redialRemoteSessionsFor.mock.calls).toEqual([
        [mockLocalHostEntry.hostId, "user-retry"],
      ]);
    });

    it("says the files could not be found when the read answers without the skill", async () => {
      await openReview(() => [hostSkill("other", "managed")]);

      expect((await screen.findByRole("status")).textContent).toBe(
        "Couldn't find this skill's files.Retry",
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("shows an edited description in the list once the edit dialog closes", async () => {
    negotiateMethods(BASE_METHODS);
    let description = REVIEW.description;
    const managed = hostSkill("review", "managed");
    const base = handlers({
      list: listed([REVIEW], "pol-1"),
      hostSkills: [managed],
    });
    const harness = mountTeamPage(poolSource("editor"), {
      ...base,
      "environment.configuration.skills.list": () =>
        listed([{ ...REVIEW, description }], "pol-1"),
      "providers.nativeMutate": () => {
        description = "Review every change.";
        return { result: { ok: true, kind: "skills", skills: [managed] } };
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const row = (await screen.findByText("review")).closest("li");
    expect(row).not.toBeNull();
    if (row === null) return;
    await userEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "When to use" }),
      {
        target: { value: "Review every change." },
      },
    );
    await userEvent.click(
      await within(dialog).findByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => {
      expect(harness.paramsOf("providers.nativeMutate")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        within(dialog).queryByRole("button", { name: "Save changes" }),
      ).toBeNull();
    });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    expect(await screen.findByText("Review every change.")).toBeTruthy();
  });

  it("reads each skill's name, description, source and providers as the serving host lists them", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW, BUILT_IN], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("all providers")).toBeTruthy();
    expect(screen.getByText("Built-in · 1.0.0 · all providers")).toBeTruthy();
    expect(screen.queryByText(/written in Settings/)).toBeNull();
    expect(screen.getByText("review").className).toContain("wrap-anywhere");
    expect(screen.getByText("Review a change.").className).toContain(
      "wrap-anywhere",
    );
    expect(harness.paramsOf("environment.configuration.skills.list")).toEqual([
      { environmentId: "env-a" },
    ]);
    await expectIntroduction(
      "Instructions agents follow for a kind of task. Acme's skills reach every provider on its hosts.",
      "Acme",
      true,
    );
  });

  it("says all providers while the host cannot switch per provider, whatever offFor holds", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed([{ ...REVIEW, offFor: ["claude-code"] }], "pol-1"),
        hostSkills: [],
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("all providers")).toBeTruthy();
  });

  it("draws the providers from offFor once the host switches per provider", async () => {
    negotiateMethods(SWITCHES);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed(
          [
            {
              ...REVIEW,
              offFor: [
                "claude-code",
                "opencode",
                "traycer",
                "openrouter",
                "huggingface",
              ],
            },
          ],
          "pol-1",
        ),
        hostSkills: [],
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Codex only")).toBeTruthy();
  });

  it("offers Edit on a written skill and Preview, with Remove, on a built-in one", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW, BUILT_IN], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const written = (await screen.findByText("review")).closest("li");
    const builtIn = screen.getByText("find-skills").closest("li");
    expect(written).not.toBeNull();
    expect(builtIn).not.toBeNull();
    if (written === null || builtIn === null) return;
    expect(within(written).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(
      within(written).getByRole("button", { name: "Remove" }),
    ).toBeTruthy();
    expect(
      within(builtIn).getByRole("button", { name: "Preview" }),
    ).toBeTruthy();
    expect(
      within(builtIn).getByRole("button", { name: "Remove" }),
    ).toBeTruthy();
  });

  it.each([
    {
      source: personalPoolSource(),
      line: "This removes review from every provider on every computer and sandbox running Personal. Its folder in Traycer's skills folder is deleted on each of them.",
    },
    {
      source: poolSource("editor"),
      line: "This removes review from every provider on every host running Acme. Its folder in Traycer's skills folder is deleted on each of them.",
    },
  ])(
    "asks before removing a written skill: $line",
    async ({ source, line }) => {
      negotiateMethods(BASE_METHODS);
      const harness = mountTeamPage(
        source,
        handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      );
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Remove" }),
      );
      const dialog = await screen.findByRole("dialog");

      expect(within(dialog).getByText("Remove review?")).toBeTruthy();
      expect(within(dialog).getByText(line)).toBeTruthy();
      expect(
        harness.paramsOf("environment.configuration.skills.remove"),
      ).toHaveLength(0);
    },
  );

  it("sends nothing when the removal is cancelled, and one remove by name when it is confirmed", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Remove" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      harness.paramsOf("environment.configuration.skills.remove"),
    ).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove skill",
      }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.remove"),
      ).toEqual([{ environmentId: "env-a", name: "review" }]);
    });
  });

  it("opens a written skill's dialog editable and a built-in one's read-only, from the viewing host's managed rows", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed([REVIEW, BUILT_IN], "pol-1"),
        hostSkills: [
          hostSkill("review", "managed"),
          hostSkill("find-skills", "managed"),
        ],
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const written = (await screen.findByText("review")).closest("li");
    const builtIn = screen.getByText("find-skills").closest("li");
    expect(written).not.toBeNull();
    expect(builtIn).not.toBeNull();
    if (written === null || builtIn === null) return;
    await userEvent.click(
      within(written).getByRole("button", { name: "Edit" }),
    );
    const editable = await screen.findByRole("dialog");
    expect(within(editable).getByRole("button", { name: "Edit" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await userEvent.click(
      within(builtIn).getByRole("button", { name: "Preview" }),
    );
    const readOnly = await screen.findByRole("dialog");
    expect(within(readOnly).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("gives a viewer Preview alone, with no Remove", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("viewer"),
      handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByRole("button", { name: "Preview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });

  it.each([
    {
      what: "the only host there is, is the one being read",
      hosts: [reachableHost],
      line: "Skills need a host running Acme.",
      verb: false,
    },
    {
      what: "another host could be read instead",
      hosts: [
        reachableHost,
        { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
      ],
      line: "Skills need a host running Acme.Pick one.",
      verb: true,
    },
  ])(
    "offers Pick one. only where the picker has something to switch to: $what",
    async ({ hosts, line, verb }) => {
      negotiateMethods(BASE_METHODS);
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: { outcome: "not_served" }, hostSkills: [] }),
        "environment.host.list": () => ({ hosts }),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe(line);
      });
      // The verb and the picker's own Select answer the same question, so
      // neither is ever drawn without the other.
      const select = screen.queryAllByRole("combobox");
      expect(screen.queryByRole("button", { name: "Pick one." }) !== null).toBe(
        verb,
      );
      expect(select.length > 0).toBe(verb);
    },
  );

  it.each([
    {
      source: personalPoolSource(),
      line: "No computer running Personal can be reached.Retry",
      picked: "Skills need a host running Personal.",
    },
    {
      source: poolSource("editor"),
      line: "No host running Acme can be reached.Retry",
      picked: "Skills need a host running Acme.",
    },
  ])(
    "says no host can be reached, with Retry and no dead Pick one, while the configuration's hosts do not answer: $line",
    async ({ source, line, picked }) => {
      negotiateMethods(BASE_METHODS);
      const world = { reachable: false };
      const harness = mountTeamPage(source, {
        ...handlers({ list: { outcome: "not_served" }, hostSkills: [] }),
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, reachable: world.reachable }],
        }),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe(line);
      });
      expect(screen.queryByRole("button", { name: "Pick one." })).toBeNull();

      // Retry reads the host list again, and the remedy follows the answer.
      world.reachable = true;
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe(picked);
      });
    },
  );

  it("names Personal on Personal's page and lists for Personal's environment", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ list: listed([], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await expectIntroduction(
      "Instructions agents follow for a kind of task. Personal's skills reach every provider on every computer and sandbox running Personal.",
      "Personal",
      false,
    );
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.skills.list")).toEqual(
        [{ environmentId: "env-personal" }],
      );
    });
    expect(
      await screen.findByText("No skills added to Personal."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Skills", level: 2 }),
    ).toBeNull();
  });

  it("names no host, and offers no host picker, for a list that came from the room", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ list: listed([REVIEW], null), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("review")).toBeTruthy();
    expect(screen.queryByText(/as reported by/)).toBeNull();
    expect(screen.queryByText("Use another host")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("reads the page's own line on the first paint, not a bare spinner", async () => {
    // No negotiated manifest: the list method's version is unknown, which is
    // the state the page opens in.
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ list: listed([REVIEW], null), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Reading Personal's skills…")).toBeTruthy();
  });

  it("says no skills are added, naming the team, when the list is empty", async () => {
    negotiateMethods(BASE_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([], null), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("No skills added to Acme.")).toBeTruthy();
    expect(
      screen.queryByText("Skills give agents instructions for a kind of task."),
    ).toBeNull();
  });

  it("marks the row being removed until the list no longer holds it", async () => {
    negotiateMethods(BASE_METHODS);
    let listedSkills: readonly EnvironmentSkillV11[] = [REVIEW];
    let release: () => void = () => undefined;
    const removal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], null), hostSkills: [] }),
      "environment.configuration.skills.list": () => listed(listedSkills, null),
      "environment.configuration.skills.remove": async () => {
        await removal;
        return { outcome: "removed" as const, reason: null };
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Remove" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove skill",
      }),
    );

    const row = async (): Promise<HTMLElement> => {
      const found = (await screen.findByText("review")).closest("li");
      if (found === null) throw new Error("no row for review");
      return found;
    };
    // In flight.
    await waitFor(async () => {
      expect(within(await row()).getByText("Removing…")).toBeTruthy();
    });
    expect(
      within(await row()).queryByRole("button", { name: "Remove" }),
    ).toBeNull();
    expect(
      within(await row()).queryByRole("button", { name: "Edit" }),
    ).toBeNull();

    // Accepted, and the read that follows still lists the skill: the row must
    // keep saying so rather than offering its verbs again.
    await act(async () => {
      release();
      await removal;
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(within(await row()).getByText("Removing…")).toBeTruthy();

    listedSkills = [];
    await act(async () => {
      await harness.queryClient.refetchQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.skills.list"),
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("review")).toBeNull();
    });
  });

  it("holds each removed row on its own, so a second removal releases neither the first nor itself when it is refused", async () => {
    negotiateMethods(BASE_METHODS);
    const SECOND: EnvironmentSkillV11 = {
      ...REVIEW,
      name: "second",
      description: null,
    };
    // The list keeps holding both names, as it does until a read catches up.
    const world = { refuse: false };
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW, SECOND], null), hostSkills: [] }),
      "environment.configuration.skills.remove": () =>
        world.refuse
          ? { outcome: "refused" as const, reason: null }
          : { outcome: "removed" as const, reason: null },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const rowOf = async (skill: string): Promise<HTMLElement> => {
      const found = (await screen.findByText(skill)).closest("li");
      if (found === null) throw new Error(`no row for ${skill}`);
      return found;
    };
    const removeFrom = async (skill: string): Promise<void> => {
      await userEvent.click(
        within(await rowOf(skill)).getByRole("button", { name: "Remove" }),
      );
      await userEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Remove skill",
        }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    };

    await removeFrom("review");
    await waitFor(async () => {
      expect(within(await rowOf("review")).getByText("Removing…")).toBeTruthy();
    });

    // The second removal is refused: it goes back to its verbs, and the first
    // one — still accepted, still listed — keeps saying it is going.
    world.refuse = true;
    await removeFrom("second");

    await waitFor(async () => {
      expect(
        within(await rowOf("second")).getByRole("button", { name: "Remove" }),
      ).toBeTruthy();
    });
    expect(within(await rowOf("review")).getByText("Removing…")).toBeTruthy();
    expect(
      within(await rowOf("review")).queryByRole("button", { name: "Remove" }),
    ).toBeNull();
  });

  it("says the read failed, naming the configuration, and Retry reads again", async () => {
    negotiateMethods(BASE_METHODS);
    let fail = true;
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () => {
        if (fail) throw new Error("host unavailable");
        return listed([REVIEW], "pol-1");
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const failure = await screen.findByText("Couldn't read Acme's skills.");
    fail = false;
    await userEvent.click(
      failure.closest("p")?.querySelector("button") ?? failure,
    );

    expect(await screen.findByText("review")).toBeTruthy();
  });

  it("says the read failed with Retry when a host has not negotiated the room list", async () => {
    negotiateMethods({ "providers.nativeMutate": { major: 1, minor: 3 } });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed([REVIEW], "pol-1"),
        hostSkills: [hostSkill("legacy", "shared")],
      }),
    );
    const viewingHost = renderHook(() => useTeamViewingHost(), {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => {
      expect(viewingHost.result.current.viewingHost?.hostId).toBe(
        reachableHost.hostId,
      );
      expect(viewingHost.result.current.client).not.toBeNull();
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("legacy")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Provider for skills" }),
    ).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.skills.list"),
    ).toHaveLength(0);
  });
});

describe("A provider's Skills tab on Personal or a team", () => {
  it("heads the card with the configuration and provider, and links to Manage skills", async () => {
    negotiateMethods(SWITCHES);
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });

    expect(
      await screen.findByRole("heading", {
        name: "Personal's skills · for Claude Code",
      }),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Manage skills" }),
    );
    expect(navigation.opened).toEqual(["skills"]);
  });

  it("disables the switches with a line until the host switches per provider, and enables them once it does", async () => {
    negotiateMethods(BASE_METHODS);
    const before = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
    );
    const { unmount } = render(
      <EnvironmentProviderSkillsTab providerId="claude-code" />,
      { wrapper: before.Wrapper },
    );

    expect(
      await screen.findByText(
        "Choosing skills per provider isn't available in this version. Every skill reaches every provider.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "review for Claude Code" }),
    ).toHaveProperty("disabled", true);
    unmount();
    cleanup();
    resetTeamPageHarness();

    negotiateMethods(SWITCHES);
    const after = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: after.Wrapper,
    });

    const enabled = await screen.findByRole("switch", {
      name: "review for Claude Code",
    });
    expect(enabled).toHaveProperty("disabled", false);
    expect(
      screen.queryByText(/Choosing skills per provider isn't available/),
    ).toBeNull();
  });

  it("switches a skill off for this provider alone against the revision it read", async () => {
    negotiateMethods(SWITCHES);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed([{ ...REVIEW, offFor: ["codex"] }], "pol-1"),
        hostSkills: [],
      }),
    );
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });

    await userEvent.click(
      await screen.findByRole("switch", { name: "review for Claude Code" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setProviders"),
      ).toEqual([
        {
          environmentId: "env-a",
          name: "review",
          offFor: ["codex", "claude-code"],
          revision: "rev-1",
        },
      ]);
    });
  });

  it.each([
    {
      move: "off",
      before: ["codex"],
      after: ["codex", "opencode", "traycer", "openrouter", "huggingface"],
    },
    {
      move: "on",
      before: ["codex", "opencode", "traycer", "openrouter", "huggingface"],
      after: ["codex"],
    },
  ])(
    "moves the OpenCode family together when OpenCode's switch goes $move",
    async ({ before, after }) => {
      negotiateMethods(SWITCHES);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({
          list: listed([{ ...REVIEW, offFor: before }], "pol-1"),
          hostSkills: [],
        }),
      );
      render(<EnvironmentProviderSkillsTab providerId="opencode" />, {
        wrapper: harness.Wrapper,
      });

      await userEvent.click(
        await screen.findByRole("switch", { name: "review for OpenCode" }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.setProviders"),
        ).toEqual([
          {
            environmentId: "env-a",
            name: "review",
            offFor: after,
            revision: "rev-1",
          },
        ]);
      });
    },
  );

  it.each([
    {
      providerId: "cursor" as const,
      before: ["codex"],
      after: ["codex", "cursor", "grok"],
    },
    {
      providerId: "grok" as const,
      before: ["codex", "cursor", "grok"],
      after: ["codex"],
    },
  ])(
    "names Cursor and Grok on $providerId's tab and moves the two together",
    async ({ providerId, before, after }) => {
      negotiateMethods(SWITCHES);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({
          list: listed([{ ...REVIEW, offFor: before }], "pol-1"),
          hostSkills: [],
        }),
      );
      render(<EnvironmentProviderSkillsTab providerId={providerId} />, {
        wrapper: harness.Wrapper,
      });

      expect(
        await screen.findByRole("heading", {
          name: "Acme's skills · for Cursor and Grok",
        }),
      ).toBeTruthy();
      await userEvent.click(
        await screen.findByRole("switch", {
          name: "review for Cursor and Grok",
        }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.setProviders"),
        ).toEqual([
          {
            environmentId: "env-a",
            name: "review",
            offFor: after,
            revision: "rev-1",
          },
        ]);
      });
    },
  );

  it("says once above the list that built-ins come with Traycer, and marks each built-in row", async () => {
    negotiateMethods(SWITCHES);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed(
          [REVIEW, BUILT_IN, { ...BUILT_IN, name: "second-built" }],
          "pol-1",
        ),
        hostSkills: [],
      }),
    );
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });

    expect(
      await screen.findByText(
        "Built-in skills come with Traycer. Switch one off for any provider that shouldn't use it.",
      ),
    ).toBeTruthy();
    const builtIn = screen.getByText("find-skills").closest("li");
    const written = screen.getByText("review").closest("li");
    expect(builtIn).not.toBeNull();
    expect(written).not.toBeNull();
    if (builtIn === null || written === null) return;
    expect(within(builtIn).getByText("Built-in")).toBeTruthy();
    expect(within(builtIn).queryByText(/come with Traycer/)).toBeNull();
    expect(within(written).queryByText(/come with Traycer/)).toBeNull();
    // Two built-in rows, and the line is said once for the list above them.
    expect(screen.getAllByText(/come with Traycer/)).toHaveLength(1);
  });

  it.each([
    { source: personalPoolSource(), word: "Personal" },
    { source: poolSource("editor"), word: "Acme" },
  ])(
    "says a built-in the configuration replaced is used instead of it, on $word",
    async ({ source, word }) => {
      negotiateMethods(SWITCHES);
      const replaced: EnvironmentSkillV11 = {
        ...BUILT_IN,
        name: "traycer-epic-brief",
        edited: true,
      };
      const harness = mountTeamPage(
        source,
        handlers({ list: listed([replaced], null), hostSkills: [] }),
      );
      render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
        wrapper: harness.Wrapper,
      });

      const row = (await screen.findByText("traycer-epic-brief")).closest("li");
      expect(row).not.toBeNull();
      if (row === null) return;
      expect(
        within(row).getByText(
          `${word} · used instead of the built-in traycer-epic-brief`,
        ),
      ).toBeTruthy();
    },
  );

  it("labels a replaced built-in with a word in its badge and the clause in its row", async () => {
    negotiateMethods(SWITCHES);
    const replaced: EnvironmentSkillV11 = {
      ...BUILT_IN,
      name: "traycer-epic-brief",
      edited: true,
    };
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        list: listed([replaced], null),
        hostSkills: [
          {
            name: "traycer-epic-brief",
            description: null,
            path: "/skills/traycer-epic-brief",
            source: "managed",
          },
        ],
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const row = (await screen.findByText("traycer-epic-brief")).closest("li");
    expect(row).not.toBeNull();
    if (row === null) return;
    // The row has room for what the source means; its line carries the
    // providers after it, so this is the clause inside that line.
    expect(
      within(row).getByText(/used instead of the built-in traycer-epic-brief/),
    ).toBeTruthy();

    await userEvent.click(within(row).getByRole("button", { name: "Preview" }));

    // The dialog's badge is a word's worth of room, and the clause would name
    // the skill the badge sits beside.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Built-in")).toBeTruthy();
    expect(
      within(dialog).queryByText(/used instead of the built-in/),
    ).toBeNull();
  });

  it.each([
    { source: personalPoolSource(), word: "Personal" },
    { source: poolSource("editor"), word: "Acme" },
  ])(
    "names the configuration's own skill by $word, never as written in Settings",
    async ({ source, word }) => {
      negotiateMethods(SWITCHES);
      const harness = mountTeamPage(
        source,
        handlers({ list: listed([REVIEW, BUILT_IN], "pol-1"), hostSkills: [] }),
      );
      render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
        wrapper: harness.Wrapper,
      });

      const written = (await screen.findByText("review")).closest("li");
      const builtIn = screen.getByText("find-skills").closest("li");
      expect(written).not.toBeNull();
      expect(builtIn).not.toBeNull();
      if (written === null || builtIn === null) return;
      expect(within(written).getByText(word)).toBeTruthy();
      expect(within(builtIn).getByText("Built-in")).toBeTruthy();
      expect(screen.queryByText(/written in Settings/)).toBeNull();
    },
  );

  it("names where each on-host skill lives, hides the configuration's names at every scope, and adds one at its scope and folder", async () => {
    negotiateMethods(SWITCHES);
    nativeScopeTargets.current = [
      { path: "/Users/dev/app", name: "app", branch: null, isWorktree: false },
      {
        path: "/Users/dev/app-wt",
        name: "app",
        branch: "feature",
        isWorktree: true,
      },
    ];
    const held: Record<string, readonly ProviderSkill[]> = {
      [hostPlaceKey("global", null)]: [
        hostSkill("review", "provider"),
        hostSkill("scratch", "provider"),
        hostSkill("shared-one", "shared"),
        hostSkill("built", "managed"),
      ],
      [hostPlaceKey("project", "/Users/dev/app")]: [
        hostSkill("review", "provider"),
        hostSkill("proj-only", "provider"),
      ],
      [hostPlaceKey("project", "/Users/dev/app-wt")]: [
        hostSkill("wt-only", "shared"),
      ],
    };
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "providers.list": (request) =>
        request.native === null
          ? {
              providers: [projectScopedProviderState("claude-code")],
              native: null,
            }
          : {
              providers: [],
              native: {
                ok: true as const,
                kind: "skills" as const,
                skills: [
                  ...(held[
                    hostPlaceKey(
                      request.native.scope,
                      request.native.workspaceRoot,
                    )
                  ] ?? []),
                ],
              },
            },
    });
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });

    const card = await screen.findByRole("region", {
      name: "On Mac mini only · not shared",
    });
    await waitFor(() => {
      expect(within(card).getAllByRole("listitem")).toHaveLength(4);
    });
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((row) =>
          Array.from(row.querySelectorAll(":scope > div > div")).map(
            (cell) => cell.textContent,
          ),
        ),
    ).toEqual([
      ["scratch", "folder on this computer"],
      ["shared-one", "folder on this computer"],
      ["proj-only", "folder on this computer · app"],
      ["wt-only", "folder on this computer · app · feature"],
    ]);
    const add = (entry: string): HTMLElement => {
      const row = within(card).getByText(entry).closest("li");
      if (row === null) throw new Error(`no row for ${entry}`);
      return within(row).getByRole("button", { name: "Add to Acme" });
    };
    await userEvent.click(add("scratch"));
    await userEvent.click(add("wt-only"));

    await waitFor(() => {
      expect(harness.paramsOf("providers.nativeMutate")).toEqual([
        {
          providerId: "claude-code",
          mutation: {
            kind: "promoteToPersonal",
            intentOperationId: null,
            entryKind: "skills",
            scope: "global",
            workspaceRoot: null,
            name: "scratch",
          },
          executableWriteGrant: null,
          expectedEnvironmentId: "env-a",
        },
        {
          providerId: "claude-code",
          mutation: {
            kind: "promoteToPersonal",
            intentOperationId: null,
            entryKind: "skills",
            scope: "project",
            workspaceRoot: "/Users/dev/app-wt",
            name: "wt-only",
          },
          executableWriteGrant: null,
          expectedEnvironmentId: "env-a",
        },
      ]);
    });
  });
});

describe("A refused skill write", () => {
  const FORBIDDEN = "You no longer have access to change these settings.";

  it.each([
    {
      outcome: "forbidden" as const,
      line: FORBIDDEN,
    },
    {
      outcome: "refused" as const,
      line: "Couldn't save these settings.",
    },
  ])(
    "says $line when a provider switch is answered $outcome",
    async ({ outcome, line }) => {
      negotiateMethods(SWITCHES);
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        "environment.configuration.skills.setProviders": () => ({
          outcome,
          revision: null,
          reason: null,
        }),
      });
      render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
        wrapper: harness.Wrapper,
      });

      await userEvent.click(
        await screen.findByRole("switch", { name: "review for Claude Code" }),
      );

      expect((await screen.findByRole("status")).textContent).toBe(line);
    },
  );

  it("shows the conflict line when a provider switch is answered stale", async () => {
    negotiateMethods(SWITCHES);
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.setProviders": () => ({
        outcome: "stale" as const,
        revision: "rev-9",
        reason: null,
      }),
    });
    render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
      wrapper: harness.Wrapper,
    });

    await userEvent.click(
      await screen.findByRole("switch", { name: "review for Claude Code" }),
    );

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
  });

  it.each([
    { outcome: "forbidden" as const, line: FORBIDDEN },
    { outcome: "refused" as const, line: "Couldn't remove this skill." },
  ])(
    "says $line when a removal is answered $outcome",
    async ({ outcome, line }) => {
      negotiateMethods(BASE_METHODS);
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        "environment.configuration.skills.remove": () => ({
          outcome,
          reason: null,
        }),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Remove" }),
      );
      await userEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Remove skill",
        }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.remove"),
        ).toHaveLength(1);
      });
      expect((await screen.findByRole("status")).textContent).toBe(line);
    },
  );
});

describe("The Skills page's update policies", () => {
  const POLICIES = {
    ...BASE_METHODS,
    "environment.configuration.skills.setPolicy": LIST,
  } as const;
  const FROZEN: EnvironmentSkillV11 = {
    ...REVIEW,
    name: "locked",
    policy: "frozen",
  };
  const saved = {
    outcome: "saved" as const,
    revision: "pol-2",
    reason: null,
  };
  const stale = {
    outcome: "stale" as const,
    revision: "pol-2",
    reason: null,
  };

  function rowOf(name: string): HTMLElement {
    const row = screen.getByText(name).closest("li");
    if (row === null) throw new Error(`no row for ${name}`);
    return row;
  }

  it("offers Preview and not Edit on a frozen skill, and Edit on an evolve one", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW, FROZEN], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    const frozen = rowOf("locked");
    expect(
      within(frozen).getByRole("button", { name: "Preview" }),
    ).toBeTruthy();
    expect(within(frozen).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      within(rowOf("review")).getByRole("button", { name: "Edit" }),
    ).toBeTruthy();
  });

  it("sends the chosen policy with the list's policy revision", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.setPolicy": () => saved,
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    await userEvent.click(
      within(rowOf("review")).getByRole("button", { name: "Frozen" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toEqual([
        {
          environmentId: "env-a",
          name: "review",
          policy: "frozen",
          revision: "pol-1",
        },
      ]);
    });
  });

  it("lists again on a stale answer and sends once more against the new revision", async () => {
    negotiateMethods(POLICIES);
    let moved = false;
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () =>
        listed([REVIEW], moved ? "pol-2" : "pol-1"),
      "environment.configuration.skills.setPolicy": () => {
        const first = !moved;
        moved = true;
        return first ? stale : saved;
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    await userEvent.click(
      within(rowOf("review")).getByRole("button", { name: "Frozen" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toMatchObject([{ revision: "pol-1" }, { revision: "pol-2" }]);
    });
    // The retry's answer is handled once the control is free again.
    await waitFor(() => {
      expect(
        within(rowOf("review"))
          .getByRole("group", { name: "Updates for review" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    });
    expect(screen.queryByText(/Changed by/)).toBeNull();
  });

  it("shows the conflict line, rather than sending a third time, when the retry is stale too", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.setPolicy": () => stale,
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    await userEvent.click(
      within(rowOf("review")).getByRole("button", { name: "Frozen" }),
    );

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.skills.setPolicy"),
    ).toHaveLength(2);
  });

  it("asks before letting an auto-update skill evolve, and sends only once confirmed", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([BUILT_IN], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.setPolicy": () => saved,
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("find-skills");
    await userEvent.click(
      within(rowOf("find-skills")).getByRole("button", { name: "Evolve" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      harness.paramsOf("environment.configuration.skills.setPolicy"),
    ).toEqual([]);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Stop updates" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toEqual([
        {
          environmentId: "env-a",
          name: "find-skills",
          policy: "evolve",
          revision: "pol-1",
        },
      ]);
    });
  });

  describe("the open detail's own Updates control", () => {
    it("shows the same choices as the row's control, enabled for an editor", async () => {
      negotiateMethods(POLICIES);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({
          list: listed([REVIEW], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
      );
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      const group = within(dialog).getByRole("group", {
        name: "Updates for review",
      });
      expect(
        within(group)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["Evolve", "Frozen"]);
      expect(group.getAttribute("aria-disabled")).toBeNull();
    });

    it("changes a skill's policy from the open detail through the same confirm and revision path as the row, and updates the pressed segment once saved", async () => {
      negotiateMethods(POLICIES);
      let moved = false;
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([BUILT_IN], "pol-1"),
          hostSkills: [hostSkill("find-skills", "managed")],
        }),
        "environment.configuration.skills.list": () =>
          listed(
            [{ ...BUILT_IN, policy: moved ? "evolve" : "auto-update" }],
            "pol-1",
          ),
        "environment.configuration.skills.setPolicy": () => {
          moved = true;
          return saved;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Preview" }),
      );
      const dialog = await screen.findByRole("dialog");
      const group = within(dialog).getByRole("group", {
        name: "Updates for find-skills",
      });
      await userEvent.click(
        within(group).getByRole("button", { name: "Evolve" }),
      );

      const confirm = await screen.findByRole("dialog", {
        name: "Stop updates for find-skills?",
      });
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toEqual([]);
      await userEvent.click(
        within(confirm).getByRole("button", { name: "Stop updates" }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.setPolicy"),
        ).toEqual([
          {
            environmentId: "env-a",
            name: "find-skills",
            policy: "evolve",
            revision: "pol-1",
          },
        ]);
      });
      await waitFor(() => {
        expect(
          within(
            within(dialog).getByRole("group", {
              name: "Updates for find-skills",
            }),
          )
            .getByRole("button", { name: "Evolve" })
            .getAttribute("aria-pressed"),
        ).toBe("true");
      });
    });

    it("leaves the detail's control disabled for a viewer, who gets Preview with no way to change it", async () => {
      negotiateMethods(POLICIES);
      const harness = mountTeamPage(
        poolSource("viewer"),
        handlers({
          list: listed([REVIEW], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
      );
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Preview" }),
      );
      const dialog = await screen.findByRole("dialog");
      const group = within(dialog).getByRole("group", {
        name: "Updates for review",
      });
      expect(group.getAttribute("aria-disabled")).toBe("true");
      for (const button of within(group).getAllByRole("button"))
        expect(button).toHaveProperty("disabled", true);
    });

    it("holds the detail's control disabled while its own write is in flight, and frees it once the answer lands", async () => {
      negotiateMethods(POLICIES);
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([FROZEN], "pol-1"),
          hostSkills: [hostSkill("locked", "managed")],
        }),
        "environment.configuration.skills.setPolicy": async () => {
          await held;
          return saved;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Preview" }),
      );
      const dialog = await screen.findByRole("dialog");
      const group = within(dialog).getByRole("group", {
        name: "Updates for locked",
      });
      await userEvent.click(
        within(group).getByRole("button", { name: "Evolve" }),
      );

      await waitFor(() => {
        expect(group.getAttribute("aria-disabled")).toBe("true");
      });
      // The row's own control takes the same write: both hold disabled
      // together. The row sits under the dialog's `aria-hidden` background,
      // so it is found as plain DOM rather than through an accessible query.
      const groups = document.querySelectorAll<HTMLElement>(
        '[role="group"][aria-label="Updates for locked"]',
      );
      const rowGroup = Array.from(groups).find((element) => element !== group);
      expect(rowGroup?.getAttribute("aria-disabled")).toBe("true");

      release();

      await waitFor(() => {
        expect(group.getAttribute("aria-disabled")).toBeNull();
      });
    });

    it("resends a policy change from the open detail against the revision a stale answer's reread returns, as the row does", async () => {
      negotiateMethods(POLICIES);
      let moved = false;
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([REVIEW], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
        "environment.configuration.skills.list": () =>
          listed([REVIEW], moved ? "pol-2" : "pol-1"),
        "environment.configuration.skills.setPolicy": () => {
          const first = !moved;
          moved = true;
          return first ? stale : saved;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      const group = within(dialog).getByRole("group", {
        name: "Updates for review",
      });
      await userEvent.click(
        within(group).getByRole("button", { name: "Frozen" }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.setPolicy"),
        ).toMatchObject([{ revision: "pol-1" }, { revision: "pol-2" }]);
      });
      // The retry's answer is handled once the control is free again.
      await waitFor(() => {
        expect(group.getAttribute("aria-disabled")).toBeNull();
      });
      expect(within(dialog).queryByText(/Changed by/)).toBeNull();
    });
  });

  describe("update and restore", () => {
    // The viewing host advertises the writes only it can make.
    const negotiateHosted = (): void => {
      negotiateMethods(POLICIES);
      negotiateMethodsOn(reachableHost.hostId, {
        "environment.configuration.skills.update": LIST,
        "environment.configuration.skills.restoreBundled": LIST,
      });
    };
    const UPDATE = "environment.configuration.skills.update";
    const applied = { outcome: "applied" as const, reason: null };
    const hasEdits = {
      outcome: "refused" as const,
      reason: "has_edits" as const,
    };
    const available = (
      policy: "evolve" | "frozen",
      edited: boolean,
    ): EnvironmentSkillV11 => ({
      ...REVIEW,
      policy,
      edited,
      updateAvailable: true,
    });

    it.each(["evolve", "frozen"] as const)(
      "asks before updating an edited %s skill, and sends the update with the confirm",
      async (policy) => {
        negotiateHosted();
        const harness = mountTeamPage(poolSource("editor"), {
          ...handlers({
            list: listed([available(policy, true)], "pol-1"),
            hostSkills: [],
          }),
          [UPDATE]: () => applied,
        });
        render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

        await userEvent.click(
          await screen.findByRole("button", { name: "Update now" }),
        );
        const dialog = await screen.findByRole("dialog");
        expect(harness.paramsOf(UPDATE)).toEqual([]);
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Update now" }),
        );

        await waitFor(() => {
          expect(harness.paramsOf(UPDATE)).toEqual([
            { environmentId: "env-a", name: "review", confirm: true },
          ]);
        });
      },
    );

    it("opens the confirm when the host answers has_edits to an update the page thought was clean", async () => {
      negotiateHosted();
      let first = true;
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([available("frozen", false)], "pol-1"),
          hostSkills: [],
        }),
        [UPDATE]: () => {
          const answer = first ? hasEdits : applied;
          first = false;
          return answer;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Update now" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Update now" }),
      );

      await waitFor(() => {
        expect(harness.paramsOf(UPDATE)).toEqual([
          { environmentId: "env-a", name: "review", confirm: false },
          { environmentId: "env-a", name: "review", confirm: true },
        ]);
      });
    });

    it("shows the new version and the new bytes in an open skill's dialog once its update is applied", async () => {
      negotiateHosted();
      let updated = false;
      const row = (): EnvironmentSkillV11 => ({
        ...REVIEW,
        origin: "bundled",
        policy: "frozen",
        version: updated ? "2.0.0" : "1.0.0",
        updateAvailable: !updated,
      });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([row()], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
        "environment.configuration.skills.list": () => listed([row()], "pol-1"),
        [UPDATE]: () => {
          updated = true;
          skillFile.text =
            "---\nname: review\n---\n\n# Use the second edition\n";
          return applied;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await screen.findByText("review");
      await userEvent.click(
        within(rowOf("review")).getByRole("button", { name: "Preview" }),
      );
      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByText("Built-in · 1.0.0")).toBeTruthy();
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Update from source" }),
      );

      expect(await within(dialog).findByText("Built-in · 2.0.0")).toBeTruthy();
      expect(
        await within(dialog).findByText(/Use the second edition/),
      ).toBeTruthy();
      expect(screen.getByRole("dialog")).toBe(dialog);
    });

    it.each<readonly [string, Partial<EnvironmentSkillV11>]>([
      ["another editor's update changes its version", { version: "2b3d80e" }],
      [
        "a switch back to auto-update replaces its edit while its version stays",
        { policy: "auto-update", edited: false },
      ],
    ])(
      "reads SKILL.md again, and shows the new instructions, when %s under the open skill",
      async (_label, moved) => {
        negotiateHosted();
        let reads = 0;
        Object.defineProperty(skillFile, "text", {
          configurable: true,
          get: () => {
            reads += 1;
            return reads === 1
              ? "---\nname: review\n---\n\n# Instructions at version one\n"
              : "---\nname: review\n---\n\n# Instructions at version two\n";
          },
          set: (value: string) => {
            Object.defineProperty(skillFile, "text", {
              configurable: true,
              writable: true,
              value,
            });
          },
        });
        let change: Partial<EnvironmentSkillV11> = {};
        const row = (): EnvironmentSkillV11 => ({
          ...REVIEW,
          policy: "evolve",
          edited: true,
          upstream: {
            source: "https://github.com/acme/skills.git",
            ref: "dev",
          },
          version: "1a2c79d",
          ...change,
        });
        const harness = mountTeamPage(poolSource("editor"), {
          ...handlers({
            list: listed([row()], "pol-1"),
            hostSkills: [hostSkill("review", "managed")],
          }),
          "environment.configuration.skills.list": () =>
            listed([row()], "pol-1"),
        });
        render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

        await screen.findByText("review");
        await userEvent.click(
          within(rowOf("review")).getByRole("button", { name: "Edit" }),
        );
        const dialog = await screen.findByRole("dialog");
        expect(
          (await within(dialog).findAllByText(/Instructions at version one/))
            .length,
        ).toBeGreaterThan(0);
        expect(reads).toBe(1);

        change = moved;
        await act(async () => {
          await harness.queryClient.invalidateQueries();
        });

        expect(
          (await within(dialog).findAllByText(/Instructions at version two/))
            .length,
        ).toBeGreaterThan(0);
        expect(within(dialog).queryAllByText(/version one/)).toHaveLength(0);
        expect(reads).toBe(2);
      },
    );

    it("disables Edit and Update from source in an open dialog while the update is pending, and frees both once it lands", async () => {
      negotiateHosted();
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reread = false;
      const row = (): EnvironmentSkillV11 => ({
        ...REVIEW,
        origin: "bundled",
        policy: "evolve",
        // A further update stays available, so the button is still drawn.
        version: reread ? "2.0.0" : "1.0.0",
        updateAvailable: true,
      });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([row()], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
        "environment.configuration.skills.list": () => listed([row()], "pol-1"),
        [UPDATE]: async () => {
          await held;
          reread = true;
          return applied;
        },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await screen.findByText("review");
      await userEvent.click(
        within(rowOf("review")).getByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      const update = await within(dialog).findByRole("button", {
        name: "Update from source",
      });
      const edit = within(dialog).getByRole("button", { name: "Edit" });
      expect(update.hasAttribute("disabled")).toBe(false);
      expect(edit.hasAttribute("disabled")).toBe(false);

      await userEvent.click(update);

      await waitFor(() => {
        expect(harness.paramsOf(UPDATE)).toHaveLength(1);
      });
      const pending = within(dialog).getByRole("button", {
        name: "Update from source",
      });
      expect(pending.hasAttribute("disabled")).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Edit" })
          .hasAttribute("disabled"),
      ).toBe(true);

      release();

      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Update from source" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(
          within(dialog)
            .getByRole("button", { name: "Edit" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    });

    describe("while the page rereads the list", () => {
      const LIST_METHOD = "environment.configuration.skills.list";

      it("holds the row's policy control disabled through the reread of a stale answer, and frees it once the reread lands", async () => {
        negotiateHosted();
        let gate: Promise<void> | null = null;
        let release: () => void = () => undefined;
        let waiting = 0;
        let chosen = false;
        const harness = mountTeamPage(poolSource("editor"), {
          ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
          [LIST_METHOD]: async () => {
            if (gate !== null) {
              waiting += 1;
              await gate;
            }
            // The reread shows the skill already holding the choice.
            return listed(
              [{ ...REVIEW, policy: chosen ? "frozen" : "evolve" }],
              "pol-2",
            );
          },
          "environment.configuration.skills.setPolicy": () => {
            chosen = true;
            gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            return stale;
          },
        });
        render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

        await screen.findByText("review");
        const group = within(rowOf("review")).getByRole("group", {
          name: "Updates for review",
        });
        await userEvent.click(
          within(group).getByRole("button", { name: "Frozen" }),
        );

        await waitFor(() => {
          expect(waiting).toBeGreaterThan(0);
        });
        expect(group.getAttribute("aria-disabled")).toBe("true");

        release();

        await waitFor(() => {
          expect(group.getAttribute("aria-disabled")).toBeNull();
        });
        expect(
          harness.paramsOf("environment.configuration.skills.setPolicy"),
        ).toHaveLength(1);
      });

      it("keeps Edit and Update from source disabled in an open dialog through the reread after an applied update", async () => {
        negotiateHosted();
        let gate: Promise<void> | null = null;
        let release: () => void = () => undefined;
        let waiting = 0;
        const row: EnvironmentSkillV11 = {
          ...REVIEW,
          origin: "bundled",
          policy: "evolve",
          updateAvailable: true,
        };
        const harness = mountTeamPage(poolSource("editor"), {
          ...handlers({
            list: listed([row], "pol-1"),
            hostSkills: [hostSkill("review", "managed")],
          }),
          [LIST_METHOD]: async () => {
            if (gate !== null) {
              waiting += 1;
              await gate;
            }
            return listed([row], "pol-1");
          },
          [UPDATE]: () => {
            gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            return applied;
          },
        });
        render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

        await screen.findByText("review");
        await userEvent.click(
          within(rowOf("review")).getByRole("button", { name: "Edit" }),
        );
        const dialog = await screen.findByRole("dialog");
        await userEvent.click(
          await within(dialog).findByRole("button", {
            name: "Update from source",
          }),
        );

        // The update has been answered; its reread is the one held.
        await waitFor(() => {
          expect(waiting).toBeGreaterThan(0);
        });
        for (const name of ["Edit", "Update from source"])
          expect(
            within(dialog)
              .getByRole("button", { name })
              .hasAttribute("disabled"),
          ).toBe(true);

        release();

        await waitFor(() => {
          for (const name of ["Edit", "Update from source"])
            expect(
              within(dialog)
                .getByRole("button", { name })
                .hasAttribute("disabled"),
            ).toBe(false);
        });
      });
    });

    it("restores a deleted built-in from the fold", async () => {
      negotiateHosted();
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        "environment.configuration.skills.list": () => ({
          ...listed([REVIEW], "pol-1"),
          deletedBundled: ["old-skill"],
        }),
        "environment.configuration.skills.restoreBundled": () => ({
          outcome: "restored" as const,
          reason: null,
        }),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Deleted built-ins" }),
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Restore" }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.restoreBundled"),
        ).toEqual([{ environmentId: "env-a", name: "old-skill" }]);
      });
    });
  });

  it("asks before putting an edited built-in back on Auto-update, and sends only once confirmed", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({
        list: listed(
          [{ ...BUILT_IN, policy: "evolve", edited: true }],
          "pol-1",
        ),
        hostSkills: [],
      }),
      "environment.configuration.skills.setPolicy": () => saved,
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("find-skills");
    await userEvent.click(
      within(rowOf("find-skills")).getByRole("button", {
        name: "Auto-update",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      harness.paramsOf("environment.configuration.skills.setPolicy"),
    ).toEqual([]);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Replace changes" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toMatchObject([{ name: "find-skills", policy: "auto-update" }]);
    });
  });

  it("opens the Auto-update confirm instead of retrying when the reread shows the skill edited, and confirms against the reread's revision", async () => {
    negotiateMethods(POLICIES);
    let reread = false;
    const clean: EnvironmentSkillV11 = {
      ...BUILT_IN,
      policy: "evolve",
      edited: false,
    };
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([clean], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () =>
        reread
          ? listed([{ ...clean, edited: true }], "pol-2")
          : listed([clean], "pol-1"),
      "environment.configuration.skills.setPolicy": () => {
        const first = !reread;
        reread = true;
        return first ? stale : saved;
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("find-skills");
    await userEvent.click(
      within(rowOf("find-skills")).getByRole("button", {
        name: "Auto-update",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      harness.paramsOf("environment.configuration.skills.setPolicy"),
    ).toHaveLength(1);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Replace changes" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setPolicy"),
      ).toMatchObject([{ revision: "pol-1" }, { revision: "pol-2" }]);
    });
  });

  describe("when the skill is removed under an open editor", () => {
    /** Opens `review`'s detail and presses Edit; `remove` then drops it from both lists. */
    async function editingThenRemoved() {
      negotiateMethods(POLICIES);
      let present = true;
      const managed = [hostSkill("review", "managed")];
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: managed }),
        "environment.configuration.skills.list": () =>
          listed(present ? [REVIEW] : [], "pol-1"),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });
      await screen.findByText("review");
      await userEvent.click(
        within(rowOf("review")).getByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        await within(dialog).findByRole("button", { name: "Edit" }),
      );
      const remove = async (): Promise<void> => {
        present = false;
        managed.splice(0);
        await act(async () => {
          await harness.queryClient.invalidateQueries();
        });
      };
      return { dialog, remove };
    }

    it("keeps a dirty draft open, locked, with the removed line, and still asks before it is discarded", async () => {
      const { dialog, remove } = await editingThenRemoved();
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "When to use" }),
        { target: { value: "Review every change." } },
      );

      await remove();

      await waitFor(() => {
        expect(
          within(dialog).getByText("This skill was removed from Acme."),
        ).toBeTruthy();
      });
      expect(
        within(dialog).getByRole("textbox", { name: "When to use" }),
      ).toHaveProperty("value", "Review every change.");
      expect(
        within(dialog)
          .getByRole("button", { name: "Save changes" })
          .hasAttribute("disabled"),
      ).toBe(true);

      await userEvent.keyboard("{Escape}");

      const confirm = await screen.findByTestId("skill-unsaved-changes-dialog");
      await userEvent.click(
        within(confirm).getByRole("button", { name: "Discard changes" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("closes a clean editor at once, with no confirm", async () => {
      const { remove } = await editingThenRemoved();

      await remove();

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(screen.queryByTestId("skill-unsaved-changes-dialog")).toBeNull();
    });
  });

  describe("when the skill turns frozen under an open editor", () => {
    const READ_ONLY_LINE =
      "This skill can't be edited while it's set to Auto-update or Frozen. Switch it to Evolve to edit it.";

    /** Opens `review`'s detail and presses Edit; the next list then reads it frozen. */
    async function editingThenFrozen() {
      negotiateMethods(POLICIES);
      let policy: "evolve" | "frozen" = "evolve";
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([REVIEW], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
        "environment.configuration.skills.list": () =>
          listed([{ ...REVIEW, policy }], "pol-1"),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });
      await screen.findByText("review");
      await userEvent.click(
        within(rowOf("review")).getByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        await within(dialog).findByRole("button", { name: "Edit" }),
      );
      const freeze = async (): Promise<void> => {
        policy = "frozen";
        await act(async () => {
          await harness.queryClient.invalidateQueries();
        });
      };
      return { dialog, freeze };
    }

    it("keeps a dirty draft, locked, with the refusal line, and still asks before it is discarded", async () => {
      const { dialog, freeze } = await editingThenFrozen();
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "When to use" }),
        { target: { value: "Review every change." } },
      );

      await freeze();

      await waitFor(() => {
        expect(within(dialog).getByText(READ_ONLY_LINE)).toBeTruthy();
      });
      expect(
        within(dialog).getByRole("textbox", { name: "When to use" }),
      ).toHaveProperty("value", "Review every change.");
      expect(
        within(dialog)
          .getByRole("button", { name: "Save changes" })
          .hasAttribute("disabled"),
      ).toBe(true);

      await userEvent.keyboard("{Escape}");

      const confirm = await screen.findByTestId("skill-unsaved-changes-dialog");
      await userEvent.click(
        within(confirm).getByRole("button", { name: "Discard changes" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("shows the read-only view at once for a clean editor, with no Save and no confirm", async () => {
      const { dialog, freeze } = await editingThenFrozen();
      expect(
        within(dialog).getByRole("button", { name: "Save changes" }),
      ).toBeTruthy();

      await freeze();

      await waitFor(() => {
        expect(
          within(dialog).queryByRole("button", { name: "Save changes" }),
        ).toBeNull();
      });
      expect(within(dialog).queryByRole("textbox")).toBeNull();
      expect(within(dialog).queryByText(READ_ONLY_LINE)).toBeNull();
      expect(screen.queryByTestId("skill-unsaved-changes-dialog")).toBeNull();
    });
  });

  describe("when the viewing host's own native list briefly drops the open skill", () => {
    // Distinct from "removed under an open editor" above: there, the ROOM's
    // configuration list drops the skill (`detailSkill`'s own retention).
    // Here the room's list still names it, but the viewing host's native
    // `providers.list` answer momentarily does not - the detail's INNER
    // `row = useLastRow(found, props.draftHeld)` is what has to hold the
    // last-read row then, independently of the outer one.
    it("keeps a dirty draft on the last host row it read, not the read-failed view, while the room's own list still names the skill", async () => {
      negotiateMethods(POLICIES);
      let onHost = true;
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([REVIEW], "pol-1"),
          hostSkills: [hostSkill("review", "managed")],
        }),
        "providers.list": (request) =>
          request.native === null
            ? {
                providers: CAPABLE.map((id) =>
                  providerState(id, { mcp: false, skills: true }),
                ),
                native: null,
              }
            : {
                providers: [],
                native: {
                  ok: true as const,
                  kind: "skills" as const,
                  skills: onHost ? [hostSkill("review", "managed")] : [],
                },
              },
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.click(
        await screen.findByRole("button", { name: "Edit" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        await within(dialog).findByRole("button", { name: "Edit" }),
      );
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "When to use" }),
        { target: { value: "A draft in progress." } },
      );

      onHost = false;
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });

      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(
        within(dialog).getByRole("textbox", { name: "When to use" }),
      ).toHaveProperty("value", "A draft in progress.");
      expect(
        within(dialog).queryByText("Couldn't find this skill's files."),
      ).toBeNull();
    });
  });

  it("offers Auto-update on a built-in and not on a skill with nothing to follow", async () => {
    negotiateMethods(POLICIES);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ list: listed([REVIEW, BUILT_IN], "pol-1"), hostSkills: [] }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    expect(
      within(rowOf("find-skills")).getByRole("button", {
        name: "Auto-update",
      }),
    ).toBeTruthy();
    const options = (name: string): string[] =>
      within(
        within(rowOf(name)).getByRole("group", {
          name: `Updates for ${name}`,
        }),
      )
        .getAllByRole("button")
        .map((button) => button.textContent);
    expect(options("review")).toEqual(["Evolve", "Frozen"]);
    expect(options("find-skills")).toEqual(["Auto-update", "Evolve", "Frozen"]);
  });

  it("freezes a room skill with no upstream without a confirm, and offers Preview and no Edit once it reads frozen", async () => {
    negotiateMethods(POLICIES);
    let frozen = false;
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () =>
        listed([{ ...REVIEW, policy: frozen ? "frozen" : "evolve" }], "pol-1"),
      "environment.configuration.skills.setPolicy": () => {
        frozen = true;
        return saved;
      },
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await screen.findByText("review");
    expect(
      within(rowOf("review")).getByRole("button", { name: "Edit" }),
    ).toBeTruthy();
    await userEvent.click(
      within(rowOf("review")).getByRole("button", { name: "Frozen" }),
    );

    await waitFor(() => {
      expect(
        within(rowOf("review"))
          .getByRole("button", { name: "Frozen" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.skills.setPolicy"),
    ).toEqual([
      {
        environmentId: "env-a",
        name: "review",
        policy: "frozen",
        revision: "pol-1",
      },
    ]);
    expect(
      within(rowOf("review")).getByRole("button", { name: "Preview" }),
    ).toBeTruthy();
    expect(
      within(rowOf("review")).queryByRole("button", { name: "Edit" }),
    ).toBeNull();
  });
});

describe("The Skills page's skills from a source", () => {
  const STATE = "environment.configuration.skills.state";
  const UPDATE = "environment.configuration.skills.update";
  const IMPORT = "environment.configuration.skills.import";
  const UPSTREAM = { source: "https://github.com/acme/skills.git", ref: "dev" };
  const FROM_SOURCE: EnvironmentSkillV11 = {
    ...REVIEW,
    name: "triage",
    upstream: UPSTREAM,
  };

  /** The viewing host advertises the methods only it can answer. */
  function negotiateHosted(
    extra: Record<string, { major: number; minor: number }>,
  ): void {
    negotiateMethods(BASE_METHODS);
    negotiateMethodsOn(reachableHost.hostId, extra);
  }
  const listedState = (
    skills: readonly {
      name: string;
      version: string | null;
      updateAvailable: boolean;
    }[],
    deletedBundled: readonly string[],
  ) => ({
    outcome: "listed" as const,
    skills: [...skills],
    deletedBundled: [...deletedBundled],
  });

  it("shows the badge and Update now when the viewing host's state finds an update the pool's list does not", async () => {
    negotiateHosted({ [STATE]: LIST, [UPDATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([FROM_SOURCE], "pol-1"), hostSkills: [] }),
      [STATE]: () =>
        listedState(
          [{ name: "triage", version: "2.0.0", updateAvailable: true }],
          [],
        ),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Update available")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  it("opens the detail on the version the viewing host's state composed over the room's own list, not the room's alone", async () => {
    negotiateHosted({ [STATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({
        list: listed([{ ...FROM_SOURCE, version: "1.0.0" }], "pol-1"),
        hostSkills: [hostSkill("triage", "managed")],
      }),
      [STATE]: () =>
        listedState(
          [{ name: "triage", version: "2.0.0", updateAvailable: false }],
          [],
        ),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "Imported from https://github.com/acme/skills.git · 2.0.0",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/1\.0\.0/)).toBeNull();
  });

  it("lists the deleted built-ins the state names in place of the list's", async () => {
    negotiateHosted({ [STATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () => ({
        ...listed([REVIEW], "pol-1"),
        deletedBundled: ["from-list"],
      }),
      [STATE]: () => listedState([], ["from-state"]),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Deleted built-ins" }),
    );
    expect(await screen.findByText("from-state")).toBeTruthy();
    expect(screen.queryByText("from-list")).toBeNull();
  });

  it("shows where a skill from a source came from under its name", async () => {
    negotiateHosted({ [STATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([FROM_SOURCE], "pol-1"), hostSkills: [] }),
      [STATE]: () => listedState([], []),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("From github.com/acme/skills · dev"),
    ).toBeTruthy();
  });

  it("offers Check for updates only beside a skill with a source, and checks with a refresh", async () => {
    negotiateHosted({ [STATE]: LIST });
    const without = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      [STATE]: () => listedState([], []),
    });
    const first = render(<EnvironmentSkillsPage />, {
      wrapper: without.Wrapper,
    });
    await screen.findByText("review");
    expect(
      screen.queryByRole("button", { name: "Check for updates" }),
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Skills", level: 2 }),
    ).toBeTruthy();
    first.unmount();
    cleanup();

    negotiateHosted({ [STATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([FROM_SOURCE], "pol-1"), hostSkills: [] }),
      [STATE]: () => listedState([], []),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const checkUpdates = await screen.findByRole("button", {
      name: "Check for updates",
    });
    const skillsHeading = screen.getByRole("heading", {
      name: "Skills",
      level: 2,
    });
    expect(skillsHeading.parentElement).toBe(checkUpdates.parentElement);
    expect(checkUpdates.closest("header")).toBeNull();
    await userEvent.click(checkUpdates);
    await waitFor(() => {
      expect(harness.paramsOf(STATE)).toContainEqual({
        environmentId: "env-a",
        refresh: true,
      });
    });
  });

  it("says the source could not be reached when Update now is answered fetch_failed", async () => {
    negotiateHosted({ [STATE]: LIST, [UPDATE]: LIST });
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([FROM_SOURCE], "pol-1"), hostSkills: [] }),
      [STATE]: () =>
        listedState(
          [{ name: "triage", version: null, updateAvailable: true }],
          [],
        ),
      [UPDATE]: () => ({
        outcome: "refused" as const,
        reason: "fetch_failed" as const,
      }),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Update now" }),
    );
    expect(
      await screen.findByText(
        "Couldn't reach this skill's source. Try again later.",
      ),
    ).toBeTruthy();
  });

  describe("Import from source", () => {
    const candidates = [
      {
        name: "triage",
        description: null,
        relPath: "skills/triage",
        installed: false,
      },
      {
        name: "review",
        description: null,
        relPath: "skills/review",
        installed: true,
      },
    ];
    const inspected: EnvironmentConfigurationSkillImportResponse = {
      outcome: "inspected",
      token: "tok-1",
      commitSha: "a".repeat(40),
      candidates,
    };

    async function readSource(
      answers: (request: {
        readonly step: "inspect" | "install";
      }) => EnvironmentConfigurationSkillImportResponse,
    ) {
      negotiateHosted({ [STATE]: LIST, [IMPORT]: LIST });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        [STATE]: () => listedState([], []),
        [IMPORT]: (request) => answers(request),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });
      await screen.findByText("review");
      expect(screen.queryByRole("button", { name: "Add skill" })).toBeNull();
      expect(screen.queryByLabelText("Skill name")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      await userEvent.click(
        screen.getByRole("button", { name: "Import from source" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Import skills from a source",
      });
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      await userEvent.type(
        within(dialog).getByLabelText("Skill source"),
        "acme/skills",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Read source" }),
      );
      return { harness, dialog };
    }

    it("reads the source, leaves an installed skill unchecked, installs the rest and closes", async () => {
      const { harness, dialog } = await readSource((request) =>
        request.step === "inspect"
          ? inspected
          : { outcome: "installed", names: ["triage"] },
      );

      expect(
        (
          await within(dialog).findByRole("checkbox", { name: "triage" })
        ).getAttribute("data-state"),
      ).toBe("checked");
      expect(
        within(dialog)
          .getByRole("checkbox", { name: "review" })
          .getAttribute("data-state"),
      ).toBe("unchecked");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Import 1 skill" }),
      );

      await waitFor(() => {
        expect(harness.paramsOf(IMPORT)).toEqual([
          { step: "inspect", environmentId: "env-a", source: "acme/skills" },
          {
            step: "install",
            environmentId: "env-a",
            token: "tok-1",
            names: ["triage"],
          },
        ]);
      });
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Import skills from a source" }),
        ).toBeNull();
      });
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });

    it("shows the upload form and import together, and import opens its sheet", async () => {
      negotiateMethods({
        ...BASE_METHODS,
        "environment.configuration.skills.upload": LIST,
      });
      negotiateMethodsOn(reachableHost.hostId, {
        [STATE]: LIST,
        [IMPORT]: LIST,
      });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        [STATE]: () => listedState([], []),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      const row = await screen.findByText("review");
      const skillName = screen.getByLabelText("Skill name");
      const importSkill = screen.getByRole("button", {
        name: "Import from source",
      });
      expect(screen.getByLabelText("Skill folder archive")).toBeTruthy();
      expect(
        screen.getByText("Choose a .tar.gz skill folder, up to 32 MB."),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add a skill" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add skill" })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(skillName.closest("[role='dialog']")).toBeNull();
      expect(importSkill.closest("[role='dialog']")).toBeNull();
      expect(
        row.compareDocumentPosition(skillName) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      await userEvent.click(importSkill);
      expect(
        await screen.findByRole("dialog", {
          name: "Import skills from a source",
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });

    it("selects the first 64 of 70 uninstalled skills, stops at the cap, and installs exactly those in order", async () => {
      const many = Array.from({ length: 70 }, (_, index) => {
        const name = `skill-${String(index + 1).padStart(2, "0")}`;
        return {
          name,
          description: null,
          relPath: `skills/${name}`,
          installed: false,
        };
      });
      const names = many.map((candidate) => candidate.name);
      const { harness, dialog } = await readSource((request) =>
        request.step === "inspect"
          ? { ...inspected, candidates: many }
          : { outcome: "installed", names: names.slice(0, 64) },
      );
      const box = (name: string) =>
        within(dialog).getByRole("checkbox", { name });

      await within(dialog).findByRole("checkbox", { name: "skill-01" });
      expect(
        within(dialog).getByText("You can import up to 64 skills at a time."),
      ).toBeTruthy();
      expect(within(dialog).getByText("64 of 70 selected")).toBeTruthy();
      expect(box("skill-64").getAttribute("data-state")).toBe("checked");
      expect(box("skill-65").getAttribute("data-state")).toBe("unchecked");
      expect(box("skill-65").hasAttribute("disabled")).toBe(true);

      const all = within(dialog).getByRole("checkbox", {
        name: "Select all skills",
      });
      await userEvent.click(all);
      expect(within(dialog).getByText("0 of 70 selected")).toBeTruthy();
      expect(box("skill-65").hasAttribute("disabled")).toBe(false);
      await userEvent.click(all);
      expect(within(dialog).getByText("64 of 70 selected")).toBeTruthy();
      expect(box("skill-65").hasAttribute("disabled")).toBe(true);

      await userEvent.click(
        within(dialog).getByRole("button", { name: "Import 64 skills" }),
      );

      await waitFor(() => {
        expect(harness.paramsOf(IMPORT)).toEqual([
          { step: "inspect", environmentId: "env-a", source: "acme/skills" },
          {
            step: "install",
            environmentId: "env-a",
            token: "tok-1",
            names: names.slice(0, 64),
          },
        ]);
      });
    });

    describe("a source with more skills than one import takes", () => {
      const many = Array.from({ length: 70 }, (_, index) => {
        const name = `skill-${String(index + 1).padStart(2, "0")}`;
        return {
          name,
          description: null,
          relPath: `skills/${name}`,
          installed: false,
        };
      });
      const readMany = () =>
        readSource((request) =>
          request.step === "inspect"
            ? { ...inspected, candidates: many }
            : { outcome: "installed", names: [] },
        );

      it("reads Select all as mixed once the selection leaves the set it chooses, and picks that set again", async () => {
        const { dialog } = await readMany();
        const box = (name: string) =>
          within(dialog).getByRole("checkbox", { name });
        await within(dialog).findByRole("checkbox", { name: "skill-01" });
        const all = within(dialog).getByRole("checkbox", {
          name: "Select all skills",
        });
        expect(all.getAttribute("aria-checked")).toBe("true");

        await userEvent.click(box("skill-10"));
        await userEvent.click(box("skill-65"));

        expect(within(dialog).getByText("64 of 70 selected")).toBeTruthy();
        expect(all.getAttribute("aria-checked")).toBe("mixed");

        await userEvent.click(all);

        expect(within(dialog).getByText("64 of 70 selected")).toBeTruthy();
        expect(box("skill-10").getAttribute("data-state")).toBe("checked");
        expect(box("skill-64").getAttribute("data-state")).toBe("checked");
        expect(box("skill-65").getAttribute("data-state")).toBe("unchecked");
        expect(box("skill-65").hasAttribute("disabled")).toBe(true);
        expect(all.getAttribute("aria-checked")).toBe("true");
      });

      it("scrolls the candidate list on its own, outside the cap line and the Import button", async () => {
        const { dialog } = await readMany();

        await within(dialog).findByRole("checkbox", { name: "skill-01" });

        const list =
          within(dialog).getAllByRole("listitem").at(0)?.parentElement ?? null;
        if (list === null) throw new Error("no candidate list");
        expect(within(list).getAllByRole("listitem")).toHaveLength(70);
        expect(list.className).toContain("overflow-y-auto");
        expect(list.className).toContain("max-h-[50dvh]");
        expect(
          list.contains(
            within(dialog).getByText(
              "You can import up to 64 skills at a time.",
            ),
          ),
        ).toBe(false);
        expect(
          list.contains(
            within(dialog).getByRole("button", { name: "Import 64 skills" }),
          ),
        ).toBe(false);
      });
    });

    describe("searching the directory", () => {
      const SEARCH = "environment.configuration.skills.search";
      type Result = {
        readonly id: string;
        readonly name: string;
        readonly installs: number;
        readonly source: string;
      };
      type SearchAnswer =
        | { readonly outcome: "found"; readonly skills: Result[] }
        | { readonly outcome: "unavailable" };
      const found = (skills: readonly Result[]): SearchAnswer => ({
        outcome: "found",
        skills: [...skills],
      });
      const triage = {
        id: "acme/skills/triage",
        name: "triage",
        installs: 12,
        source: "acme/skills",
      };

      async function openSearch(
        answer: (request: unknown) => SearchAnswer,
        inspectAnswer: EnvironmentConfigurationSkillImportResponse,
      ) {
        negotiateHosted({ [STATE]: LIST, [IMPORT]: LIST, [SEARCH]: LIST });
        const harness = mountTeamPage(poolSource("editor"), {
          ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
          [STATE]: () => listedState([], []),
          [IMPORT]: () => inspectAnswer,
          [SEARCH]: (request) => answer(request),
        });
        render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });
        await userEvent.click(
          await screen.findByRole("button", { name: "Import from source" }),
        );
        const dialog = await screen.findByRole("dialog", {
          name: "Import skills from a source",
        });
        return { harness, dialog };
      }

      it("lists results for two characters or more, and nothing for one", async () => {
        const { harness, dialog } = await openSearch(
          () => found([triage]),
          inspected,
        );
        const box = within(dialog).getByLabelText("Search skills.sh");

        await userEvent.type(box, "t");
        expect(within(dialog).queryByText("No results")).toBeNull();
        expect(within(dialog).queryByText("triage")).toBeNull();

        await userEvent.type(box, "r");

        expect(await within(dialog).findByText("triage")).toBeTruthy();
        expect(
          within(dialog).getByText(/^acme\/skills · 12 installs$/),
        ).toBeTruthy();
        expect(harness.paramsOf(SEARCH)).toEqual([
          { query: "tr", owner: null },
        ]);
      });

      it("reads the picked result's repository at once and selects only its skill", async () => {
        const several: EnvironmentConfigurationSkillImportResponse = {
          ...inspected,
          candidates: [
            {
              name: "triage",
              description: null,
              relPath: "skills/triage",
              installed: false,
            },
            {
              name: "deploy",
              description: null,
              relPath: "skills/deploy",
              installed: false,
            },
          ],
        };
        const { harness, dialog } = await openSearch(
          () => found([triage]),
          several,
        );
        await userEvent.type(
          within(dialog).getByLabelText("Search skills.sh"),
          "triage",
        );

        await userEvent.click(
          await within(dialog).findByRole("button", { name: /triage/ }),
        );

        expect(
          (
            await within(dialog).findByRole("checkbox", { name: "triage" })
          ).getAttribute("data-state"),
        ).toBe("checked");
        expect(
          within(dialog)
            .getByRole("checkbox", { name: "deploy" })
            .getAttribute("data-state"),
        ).toBe("unchecked");
        expect(within(dialog).getByText("1 of 2 selected")).toBeTruthy();
        expect(harness.paramsOf(IMPORT)).toEqual([
          { step: "inspect", environmentId: "env-a", source: "acme/skills" },
        ]);
      });

      it.each<readonly [string, boolean, string, string]>([
        [
          "the configuration already holds",
          true,
          "triage",
          "Acme already has triage. Choose another skill from this source, or go back.",
        ],
        [
          "the source no longer lists",
          false,
          "sorting",
          "This source no longer has a skill named sorting. Choose from what it holds, or go back.",
        ],
      ])(
        "selects nothing, never the other skills, for a pick %s",
        async (_label, triageInstalled, slug, line) => {
          const several: EnvironmentConfigurationSkillImportResponse = {
            ...inspected,
            candidates: [
              {
                name: "triage",
                description: null,
                relPath: "skills/triage",
                installed: triageInstalled,
              },
              {
                name: "deploy",
                description: null,
                relPath: "skills/deploy",
                installed: false,
              },
            ],
          };
          const { dialog } = await openSearch(
            () => found([{ ...triage, id: `acme/skills/${slug}`, name: slug }]),
            several,
          );
          await userEvent.type(
            within(dialog).getByLabelText("Search skills.sh"),
            slug,
          );

          await userEvent.click(
            await within(dialog).findByRole("button", {
              name: new RegExp(slug),
            }),
          );

          expect(
            (
              await within(dialog).findByRole("checkbox", { name: "deploy" })
            ).getAttribute("data-state"),
          ).toBe("unchecked");
          expect(within(dialog).getByText("0 of 2 selected")).toBeTruthy();
          expect(within(dialog).getByRole("status").textContent).toBe(line);
          expect(
            within(dialog)
              .getByRole("button", { name: /^Import/ })
              .hasAttribute("disabled"),
          ).toBe(true);
        },
      );

      it.each([
        ["an empty list", () => found([])],
        [
          "an unavailable directory",
          () => ({ outcome: "unavailable" as const }),
        ],
      ])("says No results for %s", async (_label, answer) => {
        const { dialog } = await openSearch(answer, inspected);

        await userEvent.type(
          within(dialog).getByLabelText("Search skills.sh"),
          "triage",
        );

        expect(await within(dialog).findByText("No results")).toBeTruthy();
      });
    });

    it.each<readonly ["exists" | "bundled_name", string, string]>([
      [
        "exists",
        "triage",
        "Acme already has a skill named triage. Remove it first.",
      ],
      [
        "bundled_name",
        "triage",
        "triage is the name of a built-in skill. It can't be imported under that name.",
      ],
    ])("names the %s refusal in its own line", async (reason, name, line) => {
      const { dialog } = await readSource((request) =>
        request.step === "inspect"
          ? inspected
          : { outcome: "refused", reason, name },
      );
      await userEvent.click(
        await within(dialog).findByRole("button", { name: "Import 1 skill" }),
      );

      expect(await within(dialog).findByText(line)).toBeTruthy();
    });

    it("returns to the source step when the install is answered expired", async () => {
      const { dialog } = await readSource((request) =>
        request.step === "inspect"
          ? inspected
          : { outcome: "refused", reason: "expired", name: null },
      );
      await userEvent.click(
        await within(dialog).findByRole("button", { name: "Import 1 skill" }),
      );

      expect(
        await within(dialog).findByText(
          "This source changed since it was read. Read it again.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Read source" }),
      ).toBeTruthy();
    });

    it("offers no Import button when the viewing host does not support skills.import", async () => {
      negotiateHosted({ [STATE]: LIST });
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
        [STATE]: () => listedState([], []),
      });
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await screen.findByText("review");
      expect(
        screen.queryByRole("button", { name: "Import from source" }),
      ).toBeNull();
    });
  });
});

describe("A provider's skill switch while its own write is in flight", () => {
  /** The page's own read cadence for the skills list. */
  const POLL_MS = 5_000;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** The OpenCode family a switch moves as one. */
  const FAMILY = ["opencode", "traycer", "openrouter", "huggingface"];

  type SetAnswer = {
    readonly outcome: "saved" | "forbidden" | "refused";
    readonly revision: string | null;
    readonly reason: null;
  };
  interface Gate {
    readonly promise: Promise<SetAnswer>;
    readonly resolve: (answer: SetAnswer) => void;
    readonly reject: (error: Error) => void;
  }

  function gate(): Gate {
    let resolve: Gate["resolve"] = () => undefined;
    let reject: Gate["reject"] = () => undefined;
    const promise = new Promise<SetAnswer>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  const SAVED: SetAnswer = {
    outcome: "saved",
    revision: "rev-2",
    reason: null,
  };

  /** The host's own switch state and the write it has been asked to make. */
  function mountSwitch(providerId: ProviderId, offFor: readonly string[]) {
    negotiateMethods(SWITCHES);
    const world: { offFor: readonly string[] } = { offFor };
    const write = gate();
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ list: listed([REVIEW], "pol-1"), hostSkills: [] }),
      "environment.configuration.skills.list": () =>
        listed([{ ...REVIEW, offFor: [...world.offFor] }], "pol-1"),
      "environment.configuration.skills.setProviders": () => write.promise,
    });
    render(<EnvironmentProviderSkillsTab providerId={providerId} />, {
      wrapper: harness.Wrapper,
    });
    const switchOf = (label: string): HTMLElement =>
      screen.getByRole("switch", { name: `review for ${label}` });
    const writes = (): number =>
      harness.paramsOf("environment.configuration.skills.setProviders").length;
    const listReads = (): number =>
      harness.paramsOf("environment.configuration.skills.list").length;
    /** The host's state changes; the page's own poll reads it a cadence later. */
    const observe = async (next: readonly string[]): Promise<void> => {
      world.offFor = next;
      const before = listReads();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_MS);
      });
      await waitFor(() => {
        expect(listReads()).toBeGreaterThan(before);
      });
    };
    const answer = async (result: SetAnswer): Promise<void> => {
      await act(async () => {
        write.resolve(result);
        await Promise.resolve();
      });
    };
    return { harness, write, switchOf, writes, listReads, observe, answer };
  }

  const click = (element: HTMLElement): void => {
    fireEvent.click(element);
  };
  const on = (element: HTMLElement): boolean =>
    element.getAttribute("aria-checked") === "true";
  const disabled = (element: HTMLElement): boolean =>
    element instanceof HTMLButtonElement && element.disabled;

  it("shows the submitted position at once and holds the switch disabled until a read matches it", async () => {
    const { switchOf, writes, listReads, observe, answer } = mountSwitch(
      "claude-code",
      [],
    );
    await screen.findByRole("switch", { name: "review for Claude Code" });
    expect(on(switchOf("Claude Code"))).toBe(true);

    click(switchOf("Claude Code"));

    // In flight: the position asked for, and no second write possible.
    expect(on(switchOf("Claude Code"))).toBe(false);
    expect(disabled(switchOf("Claude Code"))).toBe(true);
    await waitFor(() => expect(writes()).toBe(1));
    click(switchOf("Claude Code"));
    expect(writes()).toBe(1);

    // Accepted, and the read that follows still shows the old state: the
    // switch must not snap back, and stays disabled.
    const reads = listReads();
    await answer(SAVED);
    await waitFor(() => expect(listReads()).toBeGreaterThan(reads));
    expect(on(switchOf("Claude Code"))).toBe(false);
    expect(disabled(switchOf("Claude Code"))).toBe(true);

    // A read that shows it off for this provider: the switch is the host's,
    // and usable again.
    await observe(["claude-code"]);
    await waitFor(() => {
      expect(disabled(switchOf("Claude Code"))).toBe(false);
    });
    expect(on(switchOf("Claude Code"))).toBe(false);
    expect(writes()).toBe(1);
  });

  it("holds OpenCode's switch until a read shows the whole family off, not one member", async () => {
    const { harness, switchOf, observe, answer } = mountSwitch("opencode", []);
    await screen.findByRole("switch", { name: "review for OpenCode" });

    click(switchOf("OpenCode"));
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.setProviders"),
      ).toEqual([
        {
          environmentId: "env-a",
          name: "review",
          offFor: FAMILY,
          revision: "rev-1",
        },
      ]);
    });
    await answer(SAVED);

    // Only OpenCode itself reads off: the family has not all moved yet.
    await observe(["opencode"]);
    expect(on(switchOf("OpenCode"))).toBe(false);
    expect(disabled(switchOf("OpenCode"))).toBe(true);

    await observe(FAMILY);
    await waitFor(() => {
      expect(disabled(switchOf("OpenCode"))).toBe(false);
    });
    expect(on(switchOf("OpenCode"))).toBe(false);
  });

  it.each([
    { change: "removed", skills: [BUILT_IN] },
    {
      change: "switched for different providers",
      skills: [{ ...REVIEW, offFor: ["codex"] }, BUILT_IN],
    },
  ])(
    "unlocks the provider card when an accepted skill is $change by another member",
    async ({ skills }) => {
      negotiateMethods(SWITCHES);
      const write = gate();
      let resolveRead: (
        answer: EnvironmentConfigurationSkillsListResponseV11,
      ) => void = () => undefined;
      let nextRead = new Promise<EnvironmentConfigurationSkillsListResponseV11>(
        (resolve) => {
          resolveRead = resolve;
        },
      );
      let readingAfterWrite = false;
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({
          list: listed([REVIEW, BUILT_IN], "pol-1"),
          hostSkills: [],
        }),
        "environment.configuration.skills.list": () =>
          readingAfterWrite ? nextRead : listed([REVIEW, BUILT_IN], "pol-1"),
        "environment.configuration.skills.setProviders": () => {
          readingAfterWrite = true;
          return write.promise;
        },
      });
      render(<EnvironmentProviderSkillsTab providerId="claude-code" />, {
        wrapper: harness.Wrapper,
      });
      click(
        await screen.findByRole("switch", { name: "review for Claude Code" }),
      );
      const otherSwitch = (): HTMLElement =>
        screen.getByRole("switch", { name: "find-skills for Claude Code" });
      expect(disabled(otherSwitch())).toBe(true);
      await act(async () => {
        write.resolve(SAVED);
        await write.promise;
      });
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(disabled(otherSwitch())).toBe(true);

      // An unchanged-revision read still holds the submitted position.
      await act(async () => {
        resolveRead(listed([REVIEW, BUILT_IN], "pol-1"));
        await nextRead;
      });
      const skillList = {
        predicate: (query: { readonly queryKey: readonly unknown[] }) =>
          query.queryKey.includes("environment.configuration.skills.list"),
      };
      await waitFor(() =>
        expect(harness.queryClient.isFetching(skillList)).toBe(0),
      );
      expect(disabled(otherSwitch())).toBe(true);

      // The accepted write is superseded before its result reaches the list.
      nextRead = Promise.resolve({
        outcome: "listed",
        revision: "rev-3",
        policyRevision: "pol-1",
        skills,
        deletedBundled: [],
      });
      await act(async () => harness.queryClient.refetchQueries(skillList));
      await waitFor(() => expect(disabled(otherSwitch())).toBe(false));
      if (skills.some((skill) => skill.name === REVIEW.name)) {
        expect(
          on(screen.getByRole("switch", { name: "review for Claude Code" })),
        ).toBe(true);
      } else {
        expect(
          screen.queryByRole("switch", { name: "review for Claude Code" }),
        ).toBeNull();
      }
      click(otherSwitch());
      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.skills.setProviders"),
        ).toEqual([
          {
            environmentId: "env-a",
            name: "review",
            offFor: ["claude-code"],
            revision: "rev-1",
          },
          {
            environmentId: "env-a",
            name: "find-skills",
            offFor: ["claude-code"],
            revision: "rev-3",
          },
        ]);
      });
    },
  );

  it.each([
    { outcome: "refused" as const, line: "Couldn't save these settings." },
    {
      outcome: "forbidden" as const,
      line: "You no longer have access to change these settings.",
    },
  ])(
    "puts the switch back to the host's state and re-enables it when the write is answered $outcome",
    async ({ outcome, line }) => {
      const { switchOf, answer } = mountSwitch("claude-code", []);
      await screen.findByRole("switch", { name: "review for Claude Code" });

      click(switchOf("Claude Code"));
      expect(on(switchOf("Claude Code"))).toBe(false);
      await answer({ outcome, revision: null, reason: null });

      await waitFor(() => {
        expect(on(switchOf("Claude Code"))).toBe(true);
      });
      expect(disabled(switchOf("Claude Code"))).toBe(false);
      expect((await screen.findByRole("status")).textContent).toBe(line);
    },
  );

  it("puts the switch back and re-enables it when the write itself fails", async () => {
    const { switchOf, write } = mountSwitch("claude-code", []);
    await screen.findByRole("switch", { name: "review for Claude Code" });

    click(switchOf("Claude Code"));
    expect(on(switchOf("Claude Code"))).toBe(false);
    await act(async () => {
      write.reject(new Error("the host could not be reached"));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(on(switchOf("Claude Code"))).toBe(true);
    });
    expect(disabled(switchOf("Claude Code"))).toBe(false);
  });
});
