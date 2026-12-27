import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { negotiateMethodsOn } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type {
  HostScope,
  HostScopeSelection,
} from "@/components/settings/host-scope/use-host-scope";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { InstalledTab } from "../installed-tab";
import { useKeptTables } from "../use-kept-tables";
import { filterButton, openFilter } from "./skill-store-list-test-support";

/** The computers the app knows, the first of them the one that serves it. */
const computers = vi.hoisted<{
  list: { host: HostScopeOption; scope: Partial<HostScope> }[];
}>(() => ({ list: [] }));

vi.mock("@/components/settings/host-scope/use-host-scope", () => ({
  useHostScopeFor: (selection: HostScopeSelection): HostScope => {
    const { list } = computers;
    const shown =
      list.find(({ host }) => host.hostId === selection.scopedHostId) ??
      list.at(0);
    return hostScopeFixture({
      hosts: list.map(({ host }) => host),
      host: shown?.host ?? null,
      setHostId: selection.setScopedHostId,
      ...shown?.scope,
    });
  },
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

type Folders = Partial<Record<ProviderId, readonly string[] | Error>>;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function on(
  providerId: ProviderId,
  profiles: ProviderCliState["profiles"],
): ProviderCliState {
  const state = providerState({
    providerId,
    authStatus: "authenticated",
    profiles,
  });
  return {
    ...state,
    nativeCapabilities: {
      ...state.nativeCapabilities,
      skills: {
        actionScopes: {
          list: ["global"],
          add: [],
          create: [],
          import: [],
          remove: [],
        },
      },
    },
  };
}

/**
 * A computer whose providers list the skill folders in `folders`, or fail to.
 * A path's last part is the skill's name.
 */
function computer(
  hostId: string,
  name: string,
  input: {
    readonly providers: readonly ProviderCliState[];
    readonly foldersOf: (
      account: ProviderNativeAccountSelector | null,
    ) => Folders | Promise<Folders>;
  },
): MockHostMessenger<HostRpcRegistry> {
  const entry: HostDirectoryEntry = { ...mockLocalHostEntry, hostId };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-installed",
    handlers: {
      "providers.list": async ({ native }) => {
        if (native === null) return { providers: [...input.providers], native };
        if (native.kind !== "skills") throw new Error("asked for no skills");
        const folders = await input.foldersOf(native.account ?? null);
        const paths = folders[native.providerId] ?? [];
        if (paths instanceof Error) throw paths;
        return {
          providers: [],
          native: {
            ok: true,
            kind: "skills",
            skills: paths.map((path) => ({
              name: path.split(/[\\/]/).at(-1) ?? path,
              description: null,
              path,
              source: "provider",
            })),
          },
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  computers.list.push({
    host: hostScopeOptionFixture({
      hostId,
      name,
      isLocalMachine: computers.list.length === 0,
      isActive: computers.list.length === 0,
    }),
    scope: { client: spine.createRequester(entry) },
  });
  return messenger;
}

const HOME = "/Users/ada";
const SHARED_FOLDER = `${HOME}/.agents/skills`;

/** Claude Code and Codex share one folder and have one each of their own, and Cursor has none. */
function laptop(): MockHostMessenger<HostRpcRegistry> {
  return computer("laptop", "Laptop", {
    providers: [on("claude-code", []), on("codex", []), on("cursor", [])],
    foldersOf: () => ({
      "claude-code": [
        `${SHARED_FOLDER}/release-notes`,
        `${HOME}/.claude/skills/changelog`,
        "/srv/traycer/.skill-views/env-1/claude-code/skills/team-skill",
      ],
      codex: [`${SHARED_FOLDER}/release-notes`, `${HOME}/.codex/skills/deploy`],
    }),
  });
}

/** The tab as its page has it, which holds what is set on it. */
function InstalledOnItsPage(): ReactNode {
  return <InstalledTab kept={useKeptTables().installed} />;
}

function show(): UserEvent {
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <InstalledOnItsPage />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

/** What a screen reader has of `node`: its words without its pictures' titles. */
function wordsIn(node: HTMLElement): string {
  const words = node.cloneNode(true);
  if (!(words instanceof HTMLElement)) return "";
  for (const picture of words.querySelectorAll("[aria-hidden=true]"))
    picture.remove();
  return words.textContent;
}

/** The cells of each row on screen, top to bottom. A heading has one: its name and how many are under it. */
async function rows(): Promise<string[][]> {
  const table = await screen.findByRole("table", { name: "Installed skills" });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell").map(wordsIn));
}

/** The rows without the headings. */
async function skills(): Promise<string[][]> {
  return (await rows()).filter((cells) => cells.length > 1);
}

async function groupBy(user: UserEvent, choice: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

/** A row under its providers' heading, as the tab opens: the skill and its folder. */
const CHANGELOG = ["changelog", "~/.claude/skills/changelog"];
const RELEASE_NOTES = ["release-notes", "~/.agents/skills/release-notes"];
const DEPLOY = ["deploy", "~/.codex/skills/deploy"];

/** A row where no heading says who reads it, so a cell does. */
function foundBy(providers: string, [name, folder]: string[]): string[] {
  return [name, providers, folder];
}

const HEADS = ["Skill", "Folder"];
const HEADS_WITH_FOUND_BY = ["Skill", "Found by", "Folder"];

function heads(): string[] {
  return screen.getAllByRole("columnheader").map(wordsIn);
}

function away(): Error {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "the computer is out of reach",
    requestId: "req-installed",
    method: "providers.list",
    fatalDetails: null,
  });
}

beforeEach(() => {
  computers.list = [];
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("the Installed tab", () => {
  it("opens with each skill once: under what one provider has to itself, in the app's order, then under what several share", async () => {
    laptop();
    show();
    expect(await rows()).toEqual([
      ["Codex1"],
      DEPLOY,
      ["Claude Code1"],
      CHANGELOG,
      ["Codex and Claude Code1"],
      RELEASE_NOTES,
    ]);
    expect(screen.getByText("3 skills")).toBeTruthy();
    expect(
      screen.getByText(
        "Skills in folders on this computer. Only agents on it use them.",
      ),
    ).toBeTruthy();
  });

  it("puts what fewer providers share before what more of them do", async () => {
    const all = `${SHARED_FOLDER}/release-notes`;
    const pair = [
      `${HOME}/.claude/skills/lint`,
      `${HOME}/.claude/skills/review`,
    ];
    computer("laptop", "Laptop", {
      providers: [on("claude-code", []), on("codex", []), on("cursor", [])],
      foldersOf: () => ({
        codex: [all],
        "claude-code": [all, ...pair],
        cursor: [all, ...pair],
      }),
    });
    show();
    expect(await rows()).toEqual([
      ["Claude Code and Cursor2"],
      ["lint", "~/.claude/skills/lint"],
      ["review", "~/.claude/skills/review"],
      ["Codex, Claude Code and Cursor1"],
      RELEASE_NOTES,
    ]);
  });

  it('leaves "Found by" to the headings that say it, and draws it grouped by folder or not at all', async () => {
    laptop();
    const user = show();
    await rows();
    expect(heads()).toEqual(HEADS);
    for (const choice of ["None", "Folder"]) {
      await groupBy(user, choice);
      expect(heads()).toEqual(HEADS_WITH_FOUND_BY);
    }
    await groupBy(user, "Provider");
    expect(heads()).toEqual(HEADS);
    expect(await skills()).toContainEqual(RELEASE_NOTES);
  });

  it("names the providers that read no skills", async () => {
    laptop();
    const user = show();
    await user.click(
      await screen.findByRole("button", {
        name: "1 other provider has no skills here",
      }),
    );
    const named = await screen.findByRole("dialog");
    expect(wordsIn(within(named).getByRole("listitem"))).toBe("Cursor");
  });

  it("ungrouped, lists each folder once, and none of Traycer's own", async () => {
    laptop();
    const user = show();
    await rows();
    await groupBy(user, "None");
    expect(await rows()).toEqual([
      foundBy("Claude Code", CHANGELOG),
      foundBy("Codex", DEPLOY),
      foundBy("Codex, Claude Code", RELEASE_NOTES),
    ]);
  });

  it("groups by folder, in the order of their paths", async () => {
    laptop();
    const user = show();
    await rows();
    await groupBy(user, "Folder");
    expect(await rows()).toEqual([
      ["~/.agents/skills1"],
      foundBy("Codex, Claude Code", RELEASE_NOTES),
      ["~/.claude/skills1"],
      foundBy("Claude Code", CHANGELOG),
      ["~/.codex/skills1"],
      foundBy("Codex", DEPLOY),
    ]);
  });

  it("filters by one provider at a time, in the app's order, which leaves its own heading and those it shares", async () => {
    laptop();
    const user = show();
    await rows();
    const filter = await openFilter(user);
    expect(
      within(filter).getAllByRole("checkbox").slice(0, 2).map(wordsIn),
    ).toEqual(["Codex2", "Claude Code2"]);
    await user.click(
      within(filter).getByRole("checkbox", { name: /^Claude Code/ }),
    );
    expect(await rows()).toEqual([
      ["Claude Code1"],
      CHANGELOG,
      ["Codex and Claude Code1"],
      RELEASE_NOTES,
    ]);
    expect(filterButton().getAttribute("aria-label")).toBe("Filter, 1 on");
  });

  it("asks only the providers that are on and can list skills", async () => {
    const messenger = computer("laptop", "Laptop", {
      providers: [
        on("claude-code", []),
        { ...on("codex", []), enabled: false },
        providerState({
          providerId: "cursor",
          authStatus: "authenticated",
          profiles: [],
        }),
      ],
      foldersOf: () => ({}),
    });
    show();
    expect(
      await screen.findByText("Your providers have no skills here."),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      messenger.calls.flatMap(({ params }) =>
        JSON.stringify(params).includes('"skills"') ? [params] : [],
      ),
    ).toEqual([
      {
        native: {
          kind: "skills",
          providerId: "claude-code",
          scope: "global",
          workspaceRoot: null,
        },
      },
    ]);
  });

  it("asks Antigravity for each account that is on, as one provider", async () => {
    const account = (
      profileId: string,
      kind: "ambient" | "managed",
      enabled: boolean,
    ) =>
      legacyProfile({
        profileId,
        label: profileId,
        kind,
        enabled,
        authStatus: "authenticated",
      });
    computer("laptop", "Laptop", {
      providers: [
        on("antigravity", [
          account("terminal", "ambient", true),
          account("work", "managed", true),
          account("old", "managed", false),
        ]),
      ],
      foldersOf: (asked) => {
        const own = asked?.kind === "managed" ? asked.profileId : asked?.kind;
        return {
          antigravity: [`${HOME}/.gemini/skills/both`, `/data/${own}/own`],
        };
      },
    });
    show();
    expect(await rows()).toEqual([
      ["Antigravity3"],
      ["both", "~/.gemini/skills/both"],
      ["own", "/data/terminal/own"],
      ["own", "/data/work/own"],
    ]);
  });

  it("leaves Antigravity out on a computer too old to list one account's skills", async () => {
    negotiateMethodsOn("old-laptop", {
      "providers.list": { major: 7, minor: 0 },
    });
    computer("old-laptop", "Old laptop", {
      providers: [
        on("antigravity", [
          legacyProfile({
            profileId: "terminal",
            label: "terminal",
            kind: "ambient",
            enabled: true,
            authStatus: "authenticated",
          }),
        ]),
        on("codex", []),
      ],
      foldersOf: () => ({
        antigravity: [`${HOME}/.gemini/skills/both`],
        codex: [`${HOME}/.codex/skills/deploy`],
      }),
    });
    show();
    expect(await skills()).toEqual([DEPLOY]);
  });

  it("reads the computer that is picked, and none before it is", async () => {
    laptop();
    const studio = computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: ["C:\\Users\\ada\\.codex\\skills\\lint"] }),
    });
    const user = show();
    expect(await skills()).toContainEqual(DEPLOY);
    expect(studio.calls).toEqual([]);
    await user.click(screen.getByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    await waitFor(async () => {
      expect(await skills()).toEqual([["lint", "~\\.codex\\skills\\lint"]]);
    });
  });

  it("keeps the keyboard on the computer picker while the computer picked with it is read, and after", async () => {
    laptop();
    const read = Promise.withResolvers<Folders>();
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => read.promise,
    });
    const user = show();
    expect(await skills()).toContainEqual(DEPLOY);
    const picker = screen.getByTestId("settings-host-switcher");

    picker.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await user.keyboard("{ArrowDown}{Enter}");

    // Studio's skills are still being read.
    expect(screen.queryByRole("table")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(picker));

    read.resolve({ codex: [`${HOME}/.codex/skills/lint`] });
    await waitFor(async () => {
      expect(await skills()).toEqual([["lint", "~/.codex/skills/lint"]]);
    });
    expect(document.activeElement).toBe(picker);
  });

  it("opens on the computer Settings is picked to", async () => {
    laptop();
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/lint`] }),
    });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "studio", hostName: "Studio" },
    });
    show();
    expect(await skills()).toEqual([["lint", "~/.codex/skills/lint"]]);
  });

  it("keeps what other providers found when one cannot be read, and reads that one again", async () => {
    let codex: readonly string[] | Error = new Error("unreadable");
    computer("laptop", "Laptop", {
      providers: [on("claude-code", []), on("codex", [])],
      foldersOf: () => ({
        "claude-code": [`${HOME}/.claude/skills/review`],
        codex,
      }),
    });
    const user = show();
    expect(await skills()).toHaveLength(1);
    expect(
      screen.getByText(/Couldn't read the skills of Codex\./),
    ).toBeTruthy();
    expect(screen.queryByText(/no skills on this computer/)).toBeNull();
    const table = screen.getByRole("table");
    codex = [`${HOME}/.codex/skills/deploy`];
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => {
      expect(await skills()).toHaveLength(2);
    });
    expect(screen.getByRole("table")).toBe(table);
    expect(screen.queryByText(/Couldn't read/)).toBeNull();
  });

  it("does not say that a provider has no skills while one of its accounts cannot be read", async () => {
    computer("laptop", "Laptop", {
      providers: [
        on("codex", []),
        on("antigravity", [
          legacyProfile({
            profileId: "terminal",
            label: "terminal",
            kind: "ambient",
            enabled: true,
            authStatus: "authenticated",
          }),
          legacyProfile({
            profileId: "work",
            label: "work",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ]),
      ],
      foldersOf: (account) => ({
        codex: [`${HOME}/.codex/skills/deploy`],
        antigravity:
          account?.kind === "terminal" ? [] : new Error("unreadable"),
      }),
    });
    show();

    expect(await skills()).toEqual([DEPLOY]);
    expect(
      screen.getByText(/Couldn't read the skills of Antigravity\./),
    ).toBeTruthy();
    expect(screen.queryByText(/No skills on this computer/i)).toBeNull();
  });

  it("offers the other computers once the one it was on is gone", async () => {
    laptop();
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/lint`] }),
    });
    computers.list[0].scope = {
      hosts: [computers.list[1].host],
      host: null,
      hostId: null,
      vanishedHostId: "laptop",
      status: "vanished",
      client: null,
    };
    const user = show();

    await user.click(await screen.findByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    expect(await skills()).toEqual([["lint", "~/.codex/skills/lint"]]);
  });

  it("says that a computer is away, and tries it again", async () => {
    let answer: readonly string[] | Error = away();
    computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: answer }),
    });
    const user = show();
    expect(await screen.findByTestId("host-scope-unreachable")).toBeTruthy();
    answer = [`${HOME}/.codex/skills/deploy`];
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await skills()).toEqual([DEPLOY]);
  });

  it("asks nothing of a computer that is out of reach, and offers the others", async () => {
    laptop();
    computers.list[0].scope = { status: "unreachable", client: null };
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/lint`] }),
    });
    const user = show();
    expect(await screen.findByTestId("host-scope-unreachable")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    expect(await skills()).toHaveLength(1);
  });

  it("says that there is no computer", async () => {
    show();
    expect(await screen.findByTestId("host-scope-empty")).toBeTruthy();
    expect(
      screen.getByText(
        "Skills in folders on a computer. Only agents on it use them.",
      ),
    ).toBeTruthy();
  });
});
