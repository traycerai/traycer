import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
} from "@/components/chat/chat-diff-target";
import { TranscriptEndInsetContext } from "@/components/chat/transcript-end-inset-context";
import type {
  SandboxSetupProposalRead,
  SandboxSetupVersion,
} from "../sandbox-setup-account";
import { SandboxSetupCardFooter } from "../sandbox-setup-card-footer";
import { SandboxSetupVersionCard } from "../sandbox-setup-version-card";

vi.mock("@/components/diff/diff-content-primitive", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/diff/diff-content-primitive")
  >()),
  DiffContentPrimitive: (props: {
    readonly cacheScope: string;
    readonly patch: string;
  }) => <pre data-testid={props.cacheScope}>{props.patch}</pre>,
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-environment", () => ({
  useSandboxSetupEnvironment: () => ({ name: "Personal", openSetup: null }),
}));

/** What the read of the version a proposal was written against has answered. */
const base = vi.hoisted<{
  answer: SandboxSetupProposalRead | null | undefined;
}>(() => ({ answer: undefined }));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupVersion: (
    _environmentId: string,
    versionId: string | null,
  ) => ({ data: versionId === null ? undefined : base.answer }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRow: (_by: string, id: string | null) =>
    id === "source-mac"
      ? { environmentId: "environment-1", os: "macos", displayName: "nightly" }
      : undefined,
}));

const api = { owner: "acme", repo: "api" };
const web = { owner: "acme", repo: "web" };

function versionFor(
  repositories: SandboxSetupVersion["content"]["repositories"],
  content: Partial<SandboxSetupVersion["content"]["card"]>,
  repositoryVersions: SandboxSetupVersion["content"]["repositoryVersions"],
): SandboxSetupVersion {
  return {
    versionId: "11111111-1111-4111-8111-111111111111",
    os: "linux",
    state: "ready",
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
    baseVersionId: null,
    sourceHostId: null,
    author: null,
    proposalRepositories: repositories,
    baseScript: "echo base\n",
    content: {
      script: "echo proposed\n",
      needsSecrets: false,
      repositories,
      repositoryVersions,
      card: {
        summary: "Install tools",
        installed: [],
        checks: [],
        toCommit: [],
        updates: [],
        downloadUrls: [],
        ...content,
      },
    },
  };
}

function version(
  content: Partial<SandboxSetupVersion["content"]["card"]>,
  repositoryVersions: SandboxSetupVersion["content"]["repositoryVersions"],
) {
  return versionFor([api, web], content, repositoryVersions);
}

function card(shown: SandboxSetupVersion) {
  return (
    <SandboxSetupVersionCard
      environmentId="environment-1"
      repositories={shown.proposalRepositories}
      version={shown}
      versionNumber={shown.versionNumber}
      badge={null}
      note={null}
      message={null}
      lastRow={null}
      past={false}
      footer={null}
    />
  );
}

type Card = SandboxSetupVersion["content"]["card"];

/** A proposal written against a saved setup. */
function proposal(content: Partial<Card>): SandboxSetupVersion {
  return {
    ...version(content, []),
    baseVersionId: "22222222-2222-4222-8222-222222222222",
  };
}

function saved(tools: readonly string[]): SandboxSetupProposalRead {
  const installed = tools.map((tool) => ({ tool, version: "1" }));
  return {
    setup: { enabled: true, turnOnCount: 1 },
    version: version({ installed }, []),
  };
}

function open(row: "Installs" | "Checks"): HTMLElement {
  const button = screen.getByRole("button", {
    name: new RegExp(`^${row}`),
  });
  fireEvent.click(button);
  return button;
}

function tableRows() {
  return within(screen.getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => [
      within(row).getByRole("rowheader").textContent,
      ...within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ]);
}

/** Opens the Installs row and reads each tool's line of its table. */
function installedRows() {
  open("Installs");
  return tableRows();
}

beforeEach(() => {
  base.answer = undefined;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sandbox setup version card", () => {
  it("lists each tool with only the repositories that ask for that exact tool and version", () => {
    render(
      card(
        version(
          {
            installed: [
              { tool: "node", version: "22" },
              { tool: "node", version: "20" },
              { tool: "bun", version: "1.4" },
            ],
          },
          [
            { tool: "node", version: "22", repository: api },
            { tool: "node", version: "20", repository: web },
            { tool: "bun", version: "1.4", repository: api },
            { tool: "bun", version: "1.4", repository: web },
          ],
        ),
      ),
    );

    expect(installedRows()).toEqual([
      ["node", "22", "api"],
      ["node", "20", "web"],
      ["bun", "1.4", "api, web"],
    ]);
  });

  it("names a repository's owner where another in the setup shares its name", () => {
    const aWeb = { owner: "a", repo: "web" };
    const bWeb = { owner: "b", repo: "web" };
    render(
      card(
        versionFor(
          [aWeb, bWeb, api],
          {
            installed: [
              { tool: "node", version: "22" },
              { tool: "bun", version: "1.4" },
            ],
          },
          [
            { tool: "node", version: "22", repository: aWeb },
            { tool: "bun", version: "1.4", repository: bWeb },
            { tool: "bun", version: "1.4", repository: api },
          ],
        ),
      ),
    );

    expect(installedRows()).toEqual([
      ["node", "22", "a/web"],
      ["bun", "1.4", "b/web, api"],
    ]);
  });

  it("names the owner in the title where the setup has another repository of that name", () => {
    const aWeb = { owner: "a", repo: "web" };
    const bWeb = { owner: "b", repo: "web" };
    render(
      card({
        ...versionFor([aWeb, bWeb, api], {}, []),
        proposalRepositories: [bWeb],
      }),
    );

    expect(
      screen.getByRole("region", { name: "Setup for b/web" }),
    ).toBeTruthy();
  });

  it("names both owners where a tool's repository outside the setup shares a name with one in it", () => {
    const asked = { unpinned: false };
    render(
      card(
        versionFor(
          [{ owner: "a", repo: "web" }, api],
          {
            installed: [
              {
                ...asked,
                tool: "node",
                version: "22",
                repositories: ["a/web"],
              },
              {
                ...asked,
                tool: "bun",
                version: "1.4",
                repositories: ["c/web"],
              },
              {
                ...asked,
                tool: "jq",
                version: "1.7.1",
                repositories: ["a/web", "c/web"],
              },
            ],
          },
          [],
        ),
      ),
    );

    expect(installedRows()).toEqual([
      ["node", "22 + new", "a/web"],
      ["bun", "1.4 + new", "c/web"],
      ["jq", "1.7.1 + new", "a/web, c/web"],
    ]);
  });

  it("opens the checks by itself when one fails, with the failing one first", () => {
    render(
      card(
        version(
          {
            checks: [
              { name: "lint", outcome: "passed", detail: null },
              { name: "unit", outcome: "failed", detail: "2 tests fail" },
            ],
          },
          [],
        ),
      ),
    );

    const row = screen.getByRole("button", {
      name: /^Checks\s*1 passed\s*·\s*1 failing: unit/,
    });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["unit failed2 tests fail", "lint passed"]);
  });

  it("keeps the checks closed while none fails, and shows their detail once opened", () => {
    render(
      card(
        version(
          {
            checks: [
              { name: "lint", outcome: "passed", detail: "No warnings" },
            ],
          },
          [],
        ),
      ),
    );

    const row = screen.getByRole("button", { name: /^Checks\s*1 passed/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("No warnings")).toBeNull();
    expect(screen.getByText("1 passed").closest(".truncate")).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText("No warnings")).toBeTruthy();
  });

  it("shows both of two checks that share a name, without a duplicate key", () => {
    const errors = vi.spyOn(console, "error");
    render(
      card(
        version(
          {
            checks: [
              { name: "test", outcome: "passed", detail: "in api" },
              { name: "test", outcome: "passed", detail: "in web" },
            ],
          },
          [],
        ),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Checks/ }));

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["test passedin api", "test passedin web"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("says what a proposal's tools change, where their versions come from and which OS packages it adds", () => {
    const packages = ["curl", "git", "jq", "make", "unzip", "xz-utils", "zip"];
    const asked = { repositories: ["acme/api"], unpinned: false };
    base.answer = saved(["gh", "node"]);
    render(
      card(
        proposal({
          installed: [
            { ...asked, tool: "gh", version: "2.60.0", onSandbox: "2.60.0" },
            {
              ...asked,
              tool: "node",
              version: "24.20.0",
              onSandbox: "26.14.0",
            },
            // Replaces one on the sandbox, so never new though it is not saved.
            { ...asked, tool: "go", version: "1.26.10", onSandbox: "1.25.3" },
            {
              ...asked,
              tool: "jq",
              version: "1.7.1",
              onSandbox: null,
              versionFrom: "mise.toml",
            },
            {
              ...asked,
              tool: "sops",
              version: "3.9.0",
              unpinned: true,
              versionFrom: "latest release",
            },
          ],
          systemPackages: packages,
        }),
      ),
    );

    expect(open("Installs").textContent).toBe(
      "Installs5 tools: 2 new, node 26 → 24, go 1.25 → 1.26, 1 unpinned · 7 OS packages",
    );
    expect(tableRows()).toEqual([
      ["gh", "2.60.0", "", "api"],
      ["node", "26.14.0 → 24.20.0 changed", "", "api"],
      ["go", "1.25.3 → 1.26.10 changed", "", "api"],
      ["jq", "1.7.1 + new", "mise.toml", "api"],
      [
        "sops",
        "3.9.0 + new",
        "Unpinned: the newest release at each build",
        "api",
      ],
    ]);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(packages);
    screen.getByText(
      "This sandbox already has them: they were installed here while the proposal was checked, and Discard does not remove them.",
    );
  });

  it.each([
    { read: "no answer yet", answer: undefined },
    { read: "null", answer: null },
    {
      read: "a status without content",
      answer: {
        setup: { enabled: true, turnOnCount: 1 },
        version: {
          versionId: "22222222-2222-4222-8222-222222222222",
          os: "linux" as const,
          state: "approved" as const,
          current: true,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
        },
      },
    },
    { read: "no tools listed", answer: saved([]) },
  ])("marks no tool new on $read for the saved setup", ({ answer }) => {
    base.answer = answer;
    render(
      card(
        proposal({
          installed: [
            {
              tool: "node",
              version: "24.20.0",
              onSandbox: "26.14.0",
              unpinned: false,
            },
            { tool: "jq", version: "1.7.1", unpinned: false },
          ],
        }),
      ),
    );

    expect(open("Installs").textContent).toBe("Installs2 tools: node 26 → 24");
    expect(screen.queryByText("+ new")).toBeNull();
  });

  it("marks every tool of a first setup new, and says nothing about no packages", () => {
    render(
      card(
        version(
          {
            installed: [
              { tool: "node", version: "22", unpinned: false },
              { tool: "jq", version: "1.7.1", unpinned: false },
            ],
            systemPackages: [],
          },
          [],
        ),
      ),
    );

    expect(open("Installs").textContent).toBe("Installs2 tools: 2 new");
    expect(screen.getAllByText("+ new")).toHaveLength(2);
    expect(screen.queryByText(/OS packages/)).toBeNull();
  });

  it.each(["ready", "sent", "approved", "discarded"] as const)(
    "describes the script's effects for a %s Mac proposal with and without a source name",
    (state) => {
      const proposal = {
        ...version({ installed: [{ tool: "cocoapods", version: "1.16" }] }, []),
        os: "macos" as const,
        state,
      };
      const view = render(card({ ...proposal, sourceHostId: "source-mac" }));
      open("Installs");
      expect(
        screen.getByText(
          "Checked on nightly. What the script changed there stays, also after Discard.",
        ),
      ).toBeTruthy();
      view.rerender(card(proposal));
      expect(
        screen.getByText(
          "Checked on the Mac. What the script changed there stays, also after Discard.",
        ),
      ).toBeTruthy();
      expect(view.container.textContent).not.toMatch(
        /already has them|still has them|were installed/,
      );
    },
  );

  it("does not call the sandbox a proposal was sent from this one", () => {
    render(card({ ...version({ systemPackages: ["jq"] }, []), state: "sent" }));

    open("Installs");

    expect(
      screen.getByText(/^The sandbox it was proposed on already has them/),
    ).toBeTruthy();
    expect(screen.queryByText(/This sandbox/)).toBeNull();
  });

  it("says who ran the checks, tags the host's and keeps a fixed failure in view", () => {
    render(
      card(
        version(
          {
            checks: [
              {
                name: "unit",
                outcome: "passed",
                detail: null,
                ranBy: "agent",
                command: "bun test",
                output: "12 passed",
                earlierFailure: "A port was taken; freed it.",
              },
              {
                name: "lint",
                outcome: "passed",
                detail: null,
                ranBy: "agent",
              },
              {
                name: "Tools install",
                outcome: "passed",
                detail: null,
                ranBy: "host",
                command: "bash setup.sh install",
              },
            ],
          },
          [],
        ),
      ),
    );

    expect(open("Checks").textContent).toBe(
      "Checks3 passed (1 after a fix) · 2 run by the bot, 1 by the host",
    );
    screen.getByText(
      'The bot ran these and reported the results. The host ran the ones tagged "host".',
    );
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "unit passedFailed, then passed after a fix. A port was taken; freed it.",
      "lint passed",
      "Tools install passedhost",
    ]);
    // A check with neither a command nor output opens to nothing.
    expect(screen.queryByRole("button", { name: /^lint/ })).toBeNull();
    expect(screen.queryByText("bun test")).toBeNull();
    expect(screen.queryByText("12 passed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^unit/ }));
    expect(screen.getByText("bun test")).toBeTruthy();
    expect(screen.getByText("12 passed")).toBeTruthy();
  });

  it.each([
    {
      who: "only the bot",
      ranBy: "agent",
      summary: "Checks2 passed · run by the bot",
      line: "The bot ran these and reported the results. Each opens to its command and output.",
    },
    {
      who: "an unnamed runner",
      ranBy: undefined,
      summary: "Checks2 passed",
      line: null,
    },
  ])(
    "claims no more than it knows of checks run by $who",
    ({ ranBy, summary, line }) => {
      const ran = { outcome: "passed", detail: null, command: "make" };
      render(
        card(
          version(
            {
              checks: [
                { ...ran, name: "unit", ranBy: "agent" },
                { ...ran, name: "lint", ranBy },
              ],
            },
            [],
          ),
        ),
      );

      expect(open("Checks").textContent).toBe(summary);
      expect(screen.queryByText(/ran these/)?.textContent ?? null).toBe(line);
    },
  );

  it.each([
    { ranBy: "agent", summary: "Checks1 passed · 1 not run: e2e, no browser" },
    { ranBy: undefined, summary: "Checks1 passed · 1 skipped" },
  ])(
    "reads a skipped check run by $ranBy as $summary",
    ({ ranBy, summary }) => {
      render(
        card(
          version(
            {
              checks: [
                { name: "unit", outcome: "passed", detail: null, ranBy },
                {
                  name: "e2e",
                  outcome: "skipped",
                  detail: "no browser",
                  ranBy,
                },
              ],
            },
            [],
          ),
        ),
      );

      expect(screen.getByRole("button", { name: /^Checks/ }).textContent).toBe(
        summary,
      );
    },
  );

  it("keeps a long reason to one line while closed, and gives it in full once opened", () => {
    const detail =
      "No browser is installed on this sandbox, and installing one needs a system package the bot may not add.\nRun it on a computer.";
    render(
      card(
        version(
          {
            checks: [
              { name: "e2e", outcome: "skipped", detail, ranBy: "agent" },
            ],
          },
          [],
        ),
      ),
    );

    expect(
      screen.getByText(/^1 not run: e2e, /).classList.contains("truncate"),
    ).toBe(true);
    open("Checks");
    expect(screen.getByRole("listitem").textContent).toBe(
      `e2e skipped${detail}`,
    );
  });

  const passed = { outcome: "passed", detail: null };
  const notRun = { name: "e2e", outcome: "skipped", detail: null };

  it.each([
    {
      ran: "no check",
      checks: [{ ...notRun, ranBy: "agent" }],
      line: null,
      items: ["e2e skipped"],
    },
    {
      ran: "two of the host's three",
      checks: [
        { ...passed, name: "unit", ranBy: "host" },
        { ...passed, name: "lint", ranBy: "host" },
        { ...notRun, ranBy: "host" },
      ],
      line: "The host ran the rest.",
      items: ["e2e skipped", "unit passedhost", "lint passedhost"],
    },
    {
      ran: "one of the bot's two",
      checks: [
        { ...passed, name: "unit", ranBy: "agent" },
        { ...notRun, ranBy: "agent" },
      ],
      line: "The bot ran the rest and reported the results.",
      items: ["e2e skipped", "unit passed"],
    },
  ])(
    "says who ran the checks only of those that ran: $ran",
    ({ checks, line, items }) => {
      render(card(version({ checks }, [])));

      open("Checks");

      expect(
        screen.queryByText(/ ran (these|the rest)/)?.textContent ?? null,
      ).toBe(line);
      expect(
        screen.getAllByRole("listitem").map((item) => item.textContent),
      ).toEqual(items);
    },
  );

  const previousId = "33333333-3333-4333-8333-333333333333";
  const numbered = { versionId: previousId, versionNumber: 3 };
  const unnumbered = { versionId: previousId };

  it.each([
    {
      has: "both numbers and a change summary",
      versionNumber: 4,
      previousVersion: numbered,
      changeSummary: "adds gcloud.",
      about: "Personal · Since v3: adds gcloud.",
      pill: "v4",
    },
    {
      has: "no change summary",
      versionNumber: 4,
      previousVersion: numbered,
      changeSummary: undefined,
      about: "Personal · Install tools",
      pill: "v4",
    },
    {
      has: "no numbers",
      versionNumber: undefined,
      previousVersion: unnumbered,
      changeSummary: "adds gcloud.",
      about: "Personal · Install tools",
      pill: null,
    },
  ])(
    "says what a proposal with $has is and adds",
    ({ versionNumber, previousVersion, changeSummary, about, pill }) => {
      render(
        card({
          ...version({ changeSummary }, []),
          versionNumber,
          previousVersion,
        }),
      );

      expect(screen.getByText(/^Personal/).textContent).toBe(about);
      expect(screen.queryByText(/^v\d+$/)?.textContent ?? null).toBe(pill);
    },
  );

  it("switches the script between the saved setup and the previous version", () => {
    const onClick = vi.fn();
    const target = () => ({ onClick, onDoubleClick: vi.fn(), dragData: null });
    const text = vi.fn(target);
    const opener: ChatSnapshotDiffOpener = {
      segment: target,
      cumulative: target,
      cumulativeBundle: target,
      hash: target,
      text,
    };
    const previousScript = "echo proposed\necho extra\necho more\n";
    const { versionId } = version({}, []);
    render(
      <ChatDiffTargetContext.Provider value={opener}>
        {card({
          ...version({}, []),
          previousVersion: numbered,
          previousScript,
        })}
      </ChatDiffTargetContext.Provider>,
    );
    const row = screen.getByRole("button", { name: /^Script/ });
    fireEvent.click(row);
    const choices = within(screen.getByRole("group", { name: "Compare with" }));
    const saved = choices.getByRole("button", { name: "Since saved setup" });
    const previous = choices.getByRole("button", { name: "Since v3" });
    expect(saved.getAttribute("aria-pressed")).toBe("true");
    expect(row.textContent).toBe("ScriptSetup script+1−1");

    fireEvent.click(previous);

    expect(previous.getAttribute("aria-pressed")).toBe("true");
    expect(row.textContent).toBe("ScriptSetup script−2");
    expect(
      screen.getByTestId(`setup-script:${versionId}:previous`).textContent,
    ).toContain("-echo extra");
    fireEvent.click(
      screen.getByRole("button", { name: "Full diff: Setup script" }),
    );
    expect(text).toHaveBeenLastCalledWith(
      expect.objectContaining({
        textId: `setup-script:${versionId}:previous`,
        beforeContent: previousScript,
      }),
    );
  });

  it.each([
    {
      against: "a saved version",
      state: "approved" as const,
      baseScript: "echo base\n",
      previousVersion: numbered,
      previousScript: "echo earlier\n",
      labels: ["Since previous setup", "Since v3"],
    },
    {
      against: "no saved setup",
      state: "ready" as const,
      baseScript: null,
      previousVersion: numbered,
      previousScript: "echo earlier\n",
      labels: ["Whole script", "Since v3"],
    },
    {
      against: "an unnumbered previous version",
      state: "ready" as const,
      baseScript: "echo base\n",
      previousVersion: unnumbered,
      previousScript: "echo earlier\n",
      labels: ["Since saved setup", "Since previous version"],
    },
    {
      against: "a proposal with no previous script",
      state: "ready" as const,
      baseScript: "echo base\n",
      previousVersion: numbered,
      previousScript: undefined,
      labels: null,
    },
  ])(
    "labels the script comparisons of $against",
    ({ state, baseScript, previousVersion, previousScript, labels }) => {
      render(
        card({
          ...version({}, []),
          state,
          baseScript,
          previousVersion,
          previousScript,
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: /^Script/ }));

      const group = screen.queryByRole("group", { name: "Compare with" });
      expect(
        group === null
          ? null
          : within(group)
              .getAllByRole("button")
              .map((button) => button.textContent),
      ).toEqual(labels);
    },
  );

  it("keeps the switch on a script the previous version already had, so the reader can get back", () => {
    render(
      card({
        ...version({}, []),
        previousVersion: numbered,
        previousScript: "echo proposed\n",
      }),
    );
    const row = screen.getByRole("button", { name: /^Script/ });
    fireEvent.click(row);

    fireEvent.click(screen.getByRole("button", { name: "Since v3" }));
    expect(row.textContent).toBe("ScriptSetup scriptNo changes");

    fireEvent.click(screen.getByRole("button", { name: "Since saved setup" }));
    expect(row.textContent).toBe("ScriptSetup script+1−1");
  });

  it("counts a past version's checks without alarm, closed although one failed", () => {
    const shown = version(
      {
        checks: [
          { name: "lint", outcome: "passed", detail: null },
          { name: "unit", outcome: "failed", detail: "2 tests fail" },
        ],
      },
      [],
    );
    render(
      <SandboxSetupVersionCard
        environmentId="environment-1"
        repositories={shown.proposalRepositories}
        version={shown}
        versionNumber={undefined}
        badge={null}
        note={null}
        message={null}
        lastRow={null}
        past
        footer={null}
      />,
    );

    const row = screen.getByRole("button", { name: /^Checks/ });
    expect(row.textContent).toBe("Checks1 passed · 1 failed");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    for (const part of [row, screen.getByRole("list")])
      expect(part.querySelector(".text-destructive")).toBeNull();
  });

  it("opens the full diff of both scripts from beside the Script row", () => {
    const onClick = vi.fn();
    const target = () => ({ onClick, onDoubleClick: vi.fn(), dragData: null });
    const text = vi.fn(target);
    const opener: ChatSnapshotDiffOpener = {
      segment: target,
      cumulative: target,
      cumulativeBundle: target,
      hash: target,
      text,
    };
    render(
      <ChatDiffTargetContext.Provider value={opener}>
        {card(version({}, []))}
      </ChatDiffTargetContext.Provider>,
    );

    const row = screen.getByRole("button", { name: /^Script/ });
    const fullDiff = screen.getByRole("button", {
      name: "Full diff: Setup script",
    });
    expect(row.contains(fullDiff)).toBe(false);
    expect(fullDiff.classList).toContain("@max-md:min-h-11");
    fireEvent.click(fullDiff);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(text).toHaveBeenLastCalledWith({
      textId: "setup-script:11111111-1111-4111-8111-111111111111",
      filePath: "setup.sh",
      beforeContent: "echo base\n",
      afterContent: "echo proposed\n",
      title: "Setup script",
    });
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("offers no full diff where nothing can open one", () => {
    render(card(version({}, [])));

    expect(screen.getByRole("button", { name: /^Script/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Full diff/ })).toBeNull();
  });

  it.each([
    { where: "in a chat, the height of its message box", inset: 150 },
    { where: "outside a chat, nothing", inset: null },
  ])("keeps free under its footer, $where", ({ inset }) => {
    const footer = (
      <SandboxSetupCardFooter
        actions={{
          primary: {
            label: "Save",
            onPress: () => undefined,
            working: false,
            disabled: false,
            offReason: null,
            opens: null,
          },
          secondary: null,
          openChat: null,
          discard: null,
        }}
        to={null}
        closedForm={null}
        onFocusReturned={() => undefined}
        form={null}
        message={null}
        onSave={null}
      />
    );
    render(
      inset === null ? (
        footer
      ) : (
        <TranscriptEndInsetContext value={inset}>
          {footer}
        </TranscriptEndInsetContext>
      ),
    );

    // The hidden element the footer measures that height by.
    const covered = screen.getByRole("button", { name: "Save" }).parentElement
      ?.parentElement?.firstElementChild?.firstElementChild;
    if (!(covered instanceof HTMLElement))
      throw new Error("Expected what the footer measures");
    expect(Number.parseFloat(covered.style.height)).toBe(inset ?? 0);
  });

  it("pins the footer while the card is taller than the view, rows closed, and lets go once it fits", () => {
    const resizes: Array<() => void> = [];
    class StubResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizes.push(() => callback([], this));
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const shown = version({}, []);
    const view = render(
      <div style={{ overflowY: "auto" }}>
        <SandboxSetupVersionCard
          environmentId="environment-1"
          repositories={shown.proposalRepositories}
          version={shown}
          versionNumber={undefined}
          badge={null}
          note={null}
          message={null}
          lastRow={null}
          past={false}
          footer={
            <SandboxSetupCardFooter
              actions={{
                primary: {
                  label: "Save",
                  onPress: () => undefined,
                  working: false,
                  disabled: false,
                  offReason: null,
                  opens: null,
                },
                secondary: null,
                openChat: null,
                discard: null,
              }}
              to={null}
              closedForm={null}
              onFocusReturned={() => undefined}
              form={null}
              message={null}
              onSave={null}
            />
          }
        />
      </div>,
    );
    const footer = screen.getByRole("button", { name: "Save" }).parentElement
      ?.parentElement;
    // What overlays the foot of the view, as tall as the footer measures it.
    const covered = footer?.firstElementChild?.firstElementChild;
    const scroller = view.container.firstElementChild;
    if (!footer || !covered || !scroller)
      throw new Error("Expected the card's footer in its scroller");
    let cardHeight = 500;
    Object.defineProperty(screen.getByRole("region"), "offsetHeight", {
      get: () => cardHeight,
    });
    Object.defineProperty(scroller, "clientHeight", { get: () => 600 });
    Object.defineProperty(covered, "offsetHeight", { get: () => 150 });
    const resize = () =>
      act(() => {
        for (const report of resizes) report();
      });

    // Shorter than the scroller, but not than the part of it a person sees.
    resize();
    expect(footer.classList.contains("sticky")).toBe(true);

    cardHeight = 400;
    resize();
    expect(footer.classList.contains("sticky")).toBe(false);
  });
});
