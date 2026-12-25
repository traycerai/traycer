import { describe, expect, it } from "vitest";
import {
  GITLAB_PROJECTS_COPY,
  gitlabContinueLabel,
  gitlabLeftLine,
  gitlabLosesLine,
  gitlabPick,
  gitlabProjectsLine,
  gitlabRefusedLine,
  gitlabSaveLabel,
  gitlabStoppedLine,
  gitlabTakeOffQuestion,
  inGitlabGroup,
  type GitlabProjectsShown,
  type GitlabRefusedReason,
} from "@traycer/protocol/environment/gitlab-project-words";

describe("the words of the projects list", () => {
  it.each([
    [null, "Search projects"],
    [1, "Search projects"],
    [1240, "Search 1,240 projects"],
  ])("names the search of %s projects", (total, label) => {
    expect(GITLAB_PROJECTS_COPY.search(total)).toBe(label);
  });

  it.each([
    [1, "Group · 1 project"],
    [12, "Group · 12 projects"],
  ])("says a group holds %i projects", (count, line) => {
    expect(GITLAB_PROJECTS_COPY.group(count)).toBe(line);
  });

  it("says the list holds only the most recent projects", () => {
    expect(GITLAB_PROJECTS_COPY.recent(1100)).toBe(
      "Your 1,100 most recent projects. Search finds the rest.",
    );
  });

  it.each([
    ["sam-acme", "No match. Only projects sam-acme maintains are here"],
    [null, "No match"],
  ])("answers a search with no match for %s", (account, line) => {
    expect(GITLAB_PROJECTS_COPY.noMatch(account)).toBe(line);
  });

  it.each([
    ["sam-acme", "sam-acme isn’t a Maintainer of any project yet"],
    [null, "No projects yet"],
  ])("says %s maintains nothing", (account, line) => {
    expect(GITLAB_PROJECTS_COPY.noneMaintained(account)).toBe(line);
  });
});

const SHOWN: GitlabProjectsShown = {
  all: false,
  count: 0,
  names: [],
  picked: 0,
  progress: null,
  left: null,
  account: "sam-acme",
};

describe("the Projects line", () => {
  it("counts the connecting, whatever else is true", () => {
    expect(
      gitlabProjectsLine({
        ...SHOWN,
        all: true,
        progress: { done: 40, total: 1120 },
        left: { total: 1240, connected: 40 },
      }),
    ).toEqual({ busy: true, text: "Connecting 40 of 1,120" });
  });

  it.each<{
    readonly title: string;
    readonly shown: Partial<GitlabProjectsShown>;
    readonly text: string;
  }>([
    {
      title: "more projects than a connection covers",
      shown: { all: true, left: { total: 1240, connected: 1000 } },
      text: "1,000 of 1,240 projects connected",
    },
    {
      title: "all, with none maintained",
      shown: { all: true },
      text: "No projects yet. sam-acme isn’t a Maintainer of any",
    },
    {
      title: "all, with none maintained by an unnamed account",
      shown: { all: true, account: null },
      text: "No projects yet",
    },
    {
      title: "all",
      shown: { all: true, count: 4 },
      text: "All projects sam-acme maintains",
    },
    {
      title: "all of an unnamed account",
      shown: { all: true, count: 4, account: null },
      text: "All projects",
    },
    {
      title: "one project from a server that only counts",
      shown: { count: 1, picked: 1 },
      text: "1 project",
    },
    {
      title: "more ticked than named",
      shown: { count: 3, names: ["acme/web", "acme/api"], picked: 3 },
      text: "acme/web, acme/api +1",
    },
    {
      title: "a group",
      shown: { count: 12, names: ["acme (group)"], picked: 1 },
      text: "acme (group)",
    },
  ])("says $title", ({ shown, text }) => {
    expect(gitlabProjectsLine({ ...SHOWN, ...shown })).toEqual({
      busy: false,
      text,
    });
  });
});

describe("the trouble lines", () => {
  it.each<{
    readonly reason: GitlabRefusedReason;
    readonly account: string | null;
    readonly line: string;
  }>([
    {
      reason: "role",
      account: "sam-acme",
      line: "Couldn’t connect acme/web. sam-acme isn’t a Maintainer there",
    },
    { reason: "role", account: null, line: "Couldn’t connect acme/web" },
    { reason: "gone", account: "sam-acme", line: "Couldn’t connect acme/web" },
    {
      reason: "failed",
      account: "sam-acme",
      line: "Couldn’t connect acme/web",
    },
  ])("words a $reason refusal for $account", ({ reason, account, line }) => {
    expect(gitlabRefusedLine({ name: "acme/web", reason }, account)).toBe(line);
  });

  it("names a project that stopped", () => {
    expect(gitlabStoppedLine("acme/web")).toBe("acme/web stopped sending");
  });

  it.each([
    [1001, 1000, "1 project not connected"],
    [2240, 1000, "1,240 projects not connected"],
  ])("counts those left of %i with %i on", (total, connected, line) => {
    expect(gitlabLeftLine({ total, connected })).toBe(line);
  });

  it.each([
    [["acme/web"], "acme/web stops."],
    [["acme/web", "acme/api"], "acme/web and acme/api stop."],
    [["a/1", "a/2", "a/3"], "a/1, a/2 and a/3 stop."],
    [["a/1", "a/2", "a/3", "a/4", "a/5"], "a/1, a/2 and 3 more stop."],
  ])("lists what another account loses: %j", (names, start) => {
    expect(gitlabLosesLine(names, "kim")).toBe(
      `${start} kim isn’t a Maintainer there`,
    );
  });
});

const named = (name: string) => ({ id: name, name });

describe("ticks under a ticked group", () => {
  it.each([
    ["acme/web", true],
    ["acme/payments/api", true],
    ["acme", false],
    ["acme-tools/web", false],
  ])("answers for %s: %s", (name, inside) => {
    expect(inGitlabGroup(name, [named("acme")])).toBe(inside);
  });

  it("counts a subgroup and its project once", () => {
    const acme = { ...named("acme"), count: 12 };
    const beta = named("beta/web");

    expect(
      gitlabPick(
        [named("acme/web"), beta],
        [acme, { ...named("acme/payments"), count: 5 }],
      ),
    ).toEqual({ projects: [beta], groups: [acme], count: 13 });
  });
});

describe("the buttons that save the list", () => {
  it.each([
    [null, "Save"],
    [0, "Choose a project"],
    [1, "Save 1 project"],
    [1240, "Save 1,240 projects"],
  ])("labels a save of %s", (count, label) => {
    expect(gitlabSaveLabel(count)).toBe(label);
  });

  it.each([
    [0, 5, "Choose a project"],
    [2, 5, "Continue with 2 projects"],
    [null, null, "Continue with all projects"],
    [null, 1, "Continue with 1 project"],
    [null, 112, "Continue with all 112 projects"],
  ])("goes on with %s of %s", (count, total, label) => {
    expect(gitlabContinueLabel(count, total)).toBe(label);
  });
});

describe("the question before projects are taken off", () => {
  it("asks only about new projects when no bot uses one", () => {
    expect(
      gitlabTakeOffQuestion({ names: [], bots: 0, stopsNew: true }),
    ).toEqual({
      title: "Connect only these projects?",
      effect: "New projects stop joining.",
      confirm: "Save",
    });
  });

  it.each([
    {
      title: "one project of one bot",
      asked: { names: ["acme/docs"], bots: 1, stopsNew: false },
      question: "Disconnect acme/docs?",
      effect: "1 bot stops hearing this project.",
    },
    {
      title: "one project without a name",
      asked: { names: [null], bots: 1, stopsNew: false },
      question: "Disconnect 1 project?",
      effect: "1 bot stops hearing this project.",
    },
    {
      title: "one project of several bots",
      asked: { names: ["acme/docs"], bots: 3, stopsNew: false },
      question: "Disconnect acme/docs?",
      effect: "3 bots stop hearing this project.",
    },
    {
      title: "several projects and the new ones",
      asked: {
        names: Array.from({ length: 10 }, (_, index) => `acme/${index}`),
        bots: 3,
        stopsNew: true,
      },
      question: "Disconnect 10 projects?",
      effect: "3 bots stop hearing them, and new projects stop joining.",
    },
  ])("names $title", ({ asked, question, effect }) => {
    expect(gitlabTakeOffQuestion(asked)).toEqual({
      title: question,
      effect,
      confirm: "Disconnect",
    });
  });
});
