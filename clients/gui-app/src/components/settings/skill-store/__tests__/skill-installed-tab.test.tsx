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
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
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

/** An account of the environment that is on. */
function antigravityAccount(): ProviderProfile {
  return legacyProfile({
    profileId: "work",
    label: "work",
    kind: "managed",
    enabled: true,
    authStatus: "unknown",
  });
}

/** What an account signed out on the computer still names: its folder there. */
const SIGNED_OUT_HOME: ProviderProfile["credentialHome"] = {
  homeAddress: "/data/work",
  bindingVersion: "unknown",
  materialRevision: "unknown",
  custodyVersion: "unknown",
  custodyClass: "unknown",
  environmentPresence: {
    scope: "local",
    state: "absent",
    retainedReason: null,
    cause: "signed-out-by-person",
  },
  handoffEnvironmentId: null,
  materialFingerprint: null,
  observation: null,
  materialMatchesBinding: "unknown",
};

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

  it.each(["no-home", "placeholder-only"] as const)(
    "asks nothing of an Antigravity account the computer has no folder for, and says nothing about it (%s)",
    async (kind) => {
      const messenger = computer("laptop", "Laptop", {
        providers: [
          on("codex", []),
          on("cursor", []),
          on("antigravity", [{ ...antigravityAccount(), presence: { kind } }]),
        ],
        // As the computer answers for it, each time.
        foldersOf: (account) => ({
          codex: [`${HOME}/.codex/skills/deploy`],
          antigravity: account === null ? [] : new Error("no longer available"),
        }),
      });
      show();
      expect(await skills()).toEqual([DEPLOY]);
      expect(screen.queryByText(/Couldn't read/)).toBeNull();
      expect(
        messenger.calls.filter(({ params }) =>
          JSON.stringify(params).includes("antigravity"),
        ),
      ).toEqual([]);
      // Cursor alone was read and has none.
      expect(
        screen.getByRole("button", {
          name: "1 other provider has no skills here",
        }),
      ).toBeTruthy();
    },
  );

  it("still reads the folder of an Antigravity account that was only signed out on the computer", async () => {
    computer("laptop", "Laptop", {
      providers: [
        on("antigravity", [
          {
            ...antigravityAccount(),
            presence: { kind: "no-home" },
            credentialHome: SIGNED_OUT_HOME,
          },
        ]),
      ],
      foldersOf: () => ({ antigravity: ["/data/work/own"] }),
    });
    show();
    expect(await skills()).toEqual([["own", "/data/work/own"]]);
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
      said: () => screen.getByTestId("host-scope-unreachable"),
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
