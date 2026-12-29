import { describe, expect, it } from "vitest";
import {
  carryGitlabDraft,
  gitlabDraftOf,
  gitlabDraftPick,
  gitlabDraftSelection,
  gitlabGroupKey,
  gitlabProjectKey,
  gitlabProjectsSaveBody,
  type GitlabProjectDraft,
} from "@traycer/protocol/environment/gitlab-project-draft";
import type {
  GitlabGroupChoice,
  GitlabProjectChoicesResponse,
} from "@traycer/protocol/environment/gitlab-projects";

const HANDLE = "h".repeat(43);

const project = (id: string, name: string, selected: boolean) => ({
  id,
  name,
  selected,
});
const group = (
  id: string,
  name: string,
  count: number,
  selected: boolean,
): GitlabGroupChoice => ({ id, name, count, selected });

const list = (
  projects: GitlabProjectChoicesResponse["projects"],
  groups: readonly GitlabGroupChoice[],
): GitlabProjectChoicesResponse => ({
  handle: HANDLE,
  all: false,
  more: false,
  projects: [...projects],
  groups: [...groups],
});

/** The list of a server from before groups. */
const listWithoutGroups = (
  projects: GitlabProjectChoicesResponse["projects"],
): GitlabProjectChoicesResponse => ({
  handle: HANDLE,
  all: false,
  more: false,
  projects,
});

const draftOf = (
  keys: readonly string[],
  found: GitlabProjectDraft["found"],
): GitlabProjectDraft => ({ all: false, ticked: new Set(keys), found });

const web = project("1", "acme/web", true);
const api = project("2", "acme/api", false);

describe("the draft of a list as read", () => {
  it("ticks what is on, a group apart from the project with its id", () => {
    const draft = gitlabDraftOf(
      list([web, api], [group("2", "beta", 4, true)]),
    );

    expect(draft).toEqual(
      draftOf([gitlabProjectKey("1"), gitlabGroupKey("2")], []),
    );
  });

  it("reads the list of a server without groups", () => {
    expect(gitlabDraftOf(listWithoutGroups([web, api]))).toEqual(
      draftOf([gitlabProjectKey("1")], []),
    );
  });
});

describe("a group taken off a list as read", () => {
  const payments = group("10", "acme/payments", 2, true);
  const paymentsApi = project("2", "acme/payments/api", true);
  const paymentsCli = project("3", "acme/payments/cli", true);

  it("takes its projects off the save too", () => {
    const offered = list([web, paymentsApi, paymentsCli], [payments]);
    const read = gitlabDraftOf(offered);
    const ticked = new Set(read.ticked);
    ticked.delete(gitlabGroupKey("10"));

    expect(gitlabDraftSelection({ ...read, ticked }, offered)).toStrictEqual({
      mode: "picked",
      ids: ["1"],
      groupIds: [],
    });
  });

  it("takes a nested group and its projects off with their parent", () => {
    const read = gitlabDraftOf(
      list(
        [paymentsApi],
        [group("9", "acme", 2, true), { ...payments, count: 1 }],
      ),
    );
    const ticked = new Set(read.ticked);
    ticked.delete(gitlabGroupKey("9"));

    expect([...ticked]).toEqual([]);
  });

  it("leaves on a project ticked by hand before its group was", () => {
    const offered = list(
      [{ ...paymentsApi, selected: false }],
      [{ ...payments, selected: false }],
    );
    const ticked = new Set(gitlabDraftOf(offered).ticked);
    ticked.add(gitlabProjectKey("2"));
    ticked.add(gitlabGroupKey("10"));
    const draft = { ...gitlabDraftOf(offered), ticked };
    expect(gitlabDraftSelection(draft, offered)).toStrictEqual({
      mode: "picked",
      ids: [],
      groupIds: ["10"],
    });

    ticked.delete(gitlabGroupKey("10"));

    expect(gitlabDraftSelection(draft, offered)).toStrictEqual({
      mode: "picked",
      ids: ["2"],
      groupIds: [],
    });
  });
});

describe("a draft carried to the list that replaced its own", () => {
  const untouched = project("3", "acme/docs", true);
  const theirs = project("4", "acme/infra", false);
  const from = list([web, api, untouched, theirs], []);
  // The person unticked acme/web and ticked acme/api.
  const mine = draftOf([gitlabProjectKey("2"), gitlabProjectKey("3")], []);

  it("keeps the person's ticks and unticks on top of the others'", () => {
    const to = list(
      [
        web,
        api,
        { ...untouched, selected: false },
        { ...theirs, selected: true },
        project("5", "acme/new", true),
      ],
      [],
    );

    expect([...carryGitlabDraft(mine, from, to).ticked].sort()).toEqual([
      "project:2",
      "project:4",
      "project:5",
    ]);
  });

  it.each([
    { title: "takes their", mineAll: false, theirsAll: true, all: true },
    { title: "keeps the person's", mineAll: true, theirsAll: false, all: true },
  ])("$title choice of all projects", ({ mineAll, theirsAll, all }) => {
    const carried = carryGitlabDraft({ ...mine, all: mineAll }, from, {
      ...from,
      all: theirsAll,
    });

    expect(carried.all).toBe(all);
  });

  it("keeps a searched project ticked, and lets the new list take it over", () => {
    const listedNow = { id: "8", name: "acme/listed" };
    const stillLeftOut = { id: "9", name: "acme/left-out" };
    const carried = carryGitlabDraft(
      draftOf(
        [gitlabProjectKey("8"), gitlabProjectKey("9")],
        [listedNow, stillLeftOut],
      ),
      list([], []),
      list([{ ...listedNow, selected: false }], []),
    );

    expect(carried.found).toEqual([stillLeftOut]);
    expect([...carried.ticked].sort()).toEqual(["project:8", "project:9"]);
  });
});

describe("a group the person took off, carried to the new list", () => {
  const payments = group("10", "acme/payments", 2, true);
  const paymentsApi = project("2", "acme/payments/api", true);
  const paymentsCli = project("3", "acme/payments/cli", true);
  const from = list([web, paymentsApi, paymentsCli], [payments]);
  const read = gitlabDraftOf(from);
  const takenOff = {
    ...read,
    ticked: new Set(
      [...read.ticked].filter((key) => key !== gitlabGroupKey("10")),
    ),
  };
  const newLists = [
    { title: "still has the group on", to: from },
    {
      title: "has its projects on by themselves",
      to: list(
        [web, paymentsApi, paymentsCli],
        [{ ...payments, selected: false }],
      ),
    },
  ];

  it.each(newLists)("ticks nothing of it where the list $title", ({ to }) => {
    expect([...carryGitlabDraft(takenOff, from, to).ticked]).toEqual([
      "project:1",
    ]);
  });

  it.each(newLists)(
    "keeps a project of it ticked by hand where the list $title",
    ({ to }) => {
      const mine = {
        ...takenOff,
        ticked: new Set([...takenOff.ticked, gitlabProjectKey("2")]),
      };

      expect([...carryGitlabDraft(mine, from, to).ticked].sort()).toEqual([
        "project:1",
        "project:2",
      ]);
    },
  );

  it("ticks nothing of a nested group that the new list still has on", () => {
    const acme = group("9", "acme", 2, true);
    const before = list([], [acme, payments]);
    const takenOffParent = draftOf([], []);
    const to = list([], [{ ...acme, selected: false }, payments]);

    expect([...carryGitlabDraft(takenOffParent, before, to).ticked]).toEqual(
      [],
    );
  });
});

describe("what a draft's ticks come to", () => {
  const acme = group("10", "acme", 12, false);
  const searched = { id: "7", name: "beta/tools" };
  const offered = list([web, api, project("6", "beta/web", false)], [acme]);
  const draft = draftOf(
    [
      gitlabGroupKey("10"),
      gitlabProjectKey("1"),
      gitlabProjectKey("6"),
      gitlabProjectKey("7"),
    ],
    [searched],
  );

  it("counts the searched ones and leaves out what a ticked group holds", () => {
    expect(gitlabDraftPick(draft, offered)).toEqual({
      projects: [project("6", "beta/web", false), searched],
      groups: [acme],
      count: 14,
    });
  });

  it("names them in a save", () => {
    expect(gitlabDraftSelection(draft, offered)).toStrictEqual({
      mode: "picked",
      ids: ["6", "7"],
      groupIds: ["10"],
    });
  });

  it("names no groups to a server that offers none", () => {
    expect(
      gitlabDraftSelection(
        draftOf([gitlabProjectKey("1")], []),
        listWithoutGroups([web]),
      ),
    ).toStrictEqual({ mode: "picked", ids: ["1"] });
  });

  it("names nothing for all projects", () => {
    expect(
      gitlabDraftSelection({ ...draft, all: true }, offered),
    ).toStrictEqual({ mode: "all" });
  });
});

describe("the body of a save the person agreed to", () => {
  const draft = draftOf([gitlabProjectKey("1")], []);
  const inUse = { projectIds: ["2"], bots: 3 };

  it("agrees to the new projects stopping, and says it can ask that", () => {
    expect(
      gitlabProjectsSaveBody(list([web, api], []), draft, {
        ...inUse,
        stopsNew: true,
      }),
    ).toStrictEqual({
      handle: HANDLE,
      projects: { mode: "picked", ids: ["1"], groupIds: [] },
      agreed: { ...inUse, stopsNew: true },
      knowsStopsNew: true,
    });
  });

  it("leaves out stopsNew where nothing asked about it", () => {
    expect(
      gitlabProjectsSaveBody(list([web, api], []), draft, inUse).agreed,
    ).toStrictEqual(inUse);
  });

  it("sends an older server nothing it doesn't know", () => {
    expect(
      gitlabProjectsSaveBody(listWithoutGroups([web, api]), draft, {
        ...inUse,
        stopsNew: true,
      }),
    ).toStrictEqual({
      handle: HANDLE,
      projects: { mode: "picked", ids: ["1"] },
      agreed: inUse,
    });
  });
});
