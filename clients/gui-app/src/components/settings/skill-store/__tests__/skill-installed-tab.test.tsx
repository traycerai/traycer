import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { negotiateMethodsOn } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { InstalledTab } from "../installed-tab";
import { useKeptTables } from "../use-kept-tables";
import { filterButton, openFilter } from "./skill-store-list-test-support";
import {
  HOME,
  SHARED_FOLDER,
  computer,
  computers,
  laptop,
  on,
  queryClient,
  type Folders,
} from "./skill-installed-test-support";

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { useHostScopeForComputers } =
    await import("./skill-installed-test-support");
  return { useHostScopeFor: useHostScopeForComputers };
});
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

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

function antigravityAccount(
  profileId: string,
  kind: "ambient" | "managed",
  enabled: boolean,
) {
  return legacyProfile({
    profileId,
    label: profileId,
    kind,
    enabled,
    authStatus: "unauthenticated",
  });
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

  it("groups by folder on a Windows computer too", async () => {
    computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({
        codex: [
          "C:\\Users\\ada\\.codex\\skills\\lint",
          "C:\\Users\\ada\\.codex\\skills\\deploy",
        ],
      }),
    });
    const user = show();
    await rows();
    await groupBy(user, "Folder");
    expect(await rows()).toEqual([
      ["~\\.codex\\skills2"],
      ["deploy", "Codex", "~\\.codex\\skills\\deploy"],
      ["lint", "Codex", "~\\.codex\\skills\\lint"],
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

  it.each([
    { accounts: "no account", profiles: [] },
    {
      accounts: "the computer's own sign-in off",
      profiles: [antigravityAccount("terminal", "ambient", false)],
    },
    {
      accounts: "accounts of the environment",
      profiles: [
        antigravityAccount("terminal", "ambient", true),
        antigravityAccount("work", "managed", true),
        antigravityAccount("home", "managed", true),
      ],
    },
  ])(
    "asks Antigravity once, for the folder it has without Traycer, with $accounts listed",
    async ({ profiles }) => {
      const messenger = computer("laptop", "Laptop", {
        providers: [on("antigravity", profiles)],
        // The computer refuses an account it has no folder for, each time.
        foldersOf: (account) => ({
          antigravity:
            account?.kind === "terminal"
              ? [`${HOME}/.gemini/skills/review`]
              : new Error("no longer available"),
        }),
      });
      show();
      expect(await rows()).toEqual([
        ["Antigravity1"],
        ["review", "~/.gemini/skills/review"],
      ]);
      expect(screen.queryByText(/Couldn't read/)).toBeNull();
      expect(
        messenger.calls.filter(({ params }) =>
          JSON.stringify(params).includes("antigravity"),
        ),
      ).toHaveLength(1);
    },
  );

  it("says nothing of a provider whose folder the computer can't tell, also as it is read again", async () => {
    computer("laptop", "Laptop", {
      providers: [on("codex", []), on("cursor", []), on("antigravity", [])],
      foldersOf: () => ({
        codex: [`${HOME}/.codex/skills/deploy`],
        antigravity: "unsupported_scope",
      }),
    });
    const user = show();
    const others = async () => {
      expect(await skills()).toEqual([DEPLOY]);
      expect(screen.queryByText(/Couldn't read/)).toBeNull();
      await user.click(screen.getByRole("button", { name: /no skills here$/ }));
      const named = await screen.findByRole("dialog");
      const names = within(named).getAllByRole("listitem").map(wordsIn);
      await user.keyboard("{Escape}");
      return names;
    };
    expect(await others()).toEqual(["Cursor"]);
    await act(() => queryClient.invalidateQueries());
    expect(await others()).toEqual(["Cursor"]);
  });

  it("does not say that the providers have no skills where one of them was not read", async () => {
    computer("laptop", "Laptop", {
      providers: [on("antigravity", [])],
      foldersOf: () => ({ antigravity: "unsupported_scope" }),
    });
    show();
    expect(
      await screen.findByText("No installed skills to show."),
    ).toBeTruthy();
    expect(screen.queryByText(/Your providers have no skills/)).toBeNull();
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

  it.each([
    {
      what: "one provider",
      failure: () => new Error("unreadable"),
      review: [`${HOME}/.claude/skills/review`],
      said: () => screen.getByText(/Couldn't read the skills of Codex\./),
    },
    {
      what: "a computer",
      failure: () => new Error("unreadable"),
      review: null,
      said: () => screen.getByText(/Couldn't read the skills on /),
    },
    {
      what: "a computer that is away",
      failure: away,
      review: null,
      said: () => screen.getByText(/Can't reach Laptop from here\./),
    },
  ])(
    "keeps saying that $what can't be read while Retry reads again, with the keyboard on it",
    async ({ failure, review, said }) => {
      let read = Promise.withResolvers<Folders>();
      computer("laptop", "Laptop", {
        providers:
          review === null
            ? [on("codex", [])]
            : [on("claude-code", []), on("codex", [])],
        foldersOf: async () => ({
          ...(await read.promise),
          ...(review === null ? {} : { "claude-code": review }),
        }),
      });
      read.resolve({ codex: failure() });
      const user = show();
      const retry = await screen.findByRole("button", { name: "Retry" });
      const line = said();
      const isReading = () =>
        line.closest("[aria-busy]")?.getAttribute("aria-busy");
      expect(isReading()).toBe("false");

      read = Promise.withResolvers<Folders>();
      await user.click(retry);
      await waitFor(() => expect(isReading()).toBe("true"));
      expect(said()).toBe(line);
      expect(document.activeElement).toBe(retry);

      read.resolve({ codex: failure() });
      await waitFor(() => expect(isReading()).toBe("false"));
      expect(said()).toBe(line);
      expect(document.activeElement).toBe(retry);
    },
  );

  it("keeps the keyboard on Retry as it brings the skills of one provider while another is still read", async () => {
    let failing = true;
    const cursor = Promise.withResolvers<Folders>();
    computer("laptop", "Laptop", {
      providers: [on("codex", []), on("cursor", [])],
      foldersOf: (_account, providerId) => {
        if (failing) return { [providerId]: new Error("unreadable") };
        return providerId === "cursor"
          ? cursor.promise
          : { codex: [`${HOME}/.codex/skills/deploy`] };
      },
    });
    const user = show();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText(/Couldn't read the skills on /)).toBeTruthy();

    failing = false;
    await user.click(retry);
    expect(await skills()).toEqual([DEPLOY]);
    expect(
      screen.getByText(/Couldn't read the skills of Cursor\./),
    ).toBeTruthy();
    expect(document.activeElement).toBe(retry);

    cursor.resolve({ cursor: new Error("unreadable") });
    await waitFor(() =>
      expect(retry.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
        "false",
      ),
    );
    expect(document.activeElement).toBe(retry);
  });

  it("keeps the keyboard on Retry as a computer that was away answers and refuses", async () => {
    let failure = away();
    computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: failure }),
    });
    const user = show();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText(/Can't reach Laptop from here\./)).toBeTruthy();

    failure = new Error("unreadable");
    await user.click(retry);
    expect(
      await screen.findByText(/Couldn't read the skills on /),
    ).toBeTruthy();
    expect(document.activeElement).toBe(retry);
  });

  it("keeps the keyboard on Retry as it brings the providers and their skills can't be read then", async () => {
    let providers: ProviderCliState[] | Error = new Error("unreadable");
    const codex = Promise.withResolvers<Folders>();
    const messenger = computer("laptop", "Laptop", {
      providers: () => {
        if (providers instanceof Error) throw providers;
        return providers;
      },
      foldersOf: () => codex.promise,
    });
    const user = show();
    const retry = await screen.findByRole("button", { name: "Retry" });
    const isReading = () =>
      retry.closest("[aria-busy]")?.getAttribute("aria-busy");

    providers = [on("codex", [])];
    await user.click(retry);
    // The providers are there, and Codex is read for the first time.
    await waitFor(() =>
      expect(JSON.stringify(messenger.calls)).toContain('"codex"'),
    );
    expect(isReading()).toBe("true");
    expect(document.activeElement).toBe(retry);

    codex.resolve({ codex: new Error("unreadable") });
    await waitFor(() => expect(isReading()).toBe("false"));
    expect(document.activeElement).toBe(retry);
  });

  it("does not say that a provider has no skills once it can't be read any more", async () => {
    let cursor: readonly string[] | Error = [];
    computer("laptop", "Laptop", {
      providers: [on("codex", []), on("cursor", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/deploy`], cursor }),
    });
    show();
    await screen.findByRole("button", {
      name: "1 other provider has no skills here",
    });

    cursor = new Error("unreadable");
    await act(() => queryClient.invalidateQueries());

    expect(
      await screen.findByText(/Couldn't read the skills of Cursor\./),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /no skills here/ })).toBeNull();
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
    expect(
      await screen.findByText(/Can't reach Laptop from here\./),
    ).toBeTruthy();
    answer = [`${HOME}/.codex/skills/deploy`];
    await user.click(screen.getByRole("button", { name: "Retry" }));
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
