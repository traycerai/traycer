import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  GITLAB_PROJECT_CHOICES_LIMIT,
  GITLAB_PROJECT_LIMIT,
  GITLAB_PROJECT_SEARCH_LIMIT,
  gitlabLinkResponseReaderSchema,
  gitlabLinkResponseSchema,
  gitlabProjectChoicesResponseReaderSchema,
  gitlabProjectChoicesResponseSchema,
  gitlabProjectsChangedReaderSchema,
  gitlabProjectsChangedSchema,
  gitlabProjectsLeftQuerySchema,
  gitlabProjectSearchBodySchema,
  gitlabProjectSearchResponseReaderSchema,
  gitlabProjectSearchResponseSchema,
  gitlabProjectsResponseReaderSchema,
  gitlabProjectsResponseSchema,
  gitlabProjectsSaveBodySchema,
  gitlabProjectsSaveResponseReaderSchema,
  gitlabProjectsSaveResponseSchema,
} from "@traycer/protocol/environment/gitlab-projects";

const HANDLE = "aZ09_-".padEnd(43, "b");
const summary = { all: false, count: 2 };
const project = { id: "42", name: "acme/web", selected: true };
const choices = { handle: HANDLE, all: false, more: true, projects: [project] };
const picked = (ids: readonly string[]) => ({
  handle: HANDLE,
  projects: { mode: "picked", ids },
});
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index + 1));
const choicesOf = (count: number) => ({
  ...choices,
  projects: ids(count).map((id) => ({ ...project, id })),
});

describe("the GitLab projects summary", () => {
  it("accepts only its own fields, and the reader drops the rest", () => {
    const newer = { ...summary, extra: true };

    expect(gitlabProjectsResponseSchema.parse(summary)).toEqual(summary);
    expect(gitlabProjectsResponseSchema.safeParse(newer).success).toBe(false);
    expect(gitlabProjectsResponseReaderSchema.parse(newer)).toEqual(summary);
  });

  it.each([-1, 1.5])("refuses a count of %s", (count) => {
    expect(
      gitlabProjectsResponseSchema.safeParse({ ...summary, count }).success,
    ).toBe(false);
  });
});

describe("the GitLab projects summary with what a newer server adds", () => {
  const full = {
    ...summary,
    names: ["acme/web", "acme/payments (group)"],
    picked: 2,
    progress: { done: 1, total: 3 },
    refused: [{ id: "7", name: "acme/api", reason: "role" }],
    stopped: [{ id: "8", name: "acme/old" }],
    left: { total: 1_200, connected: 1_000 },
    account: "sam-acme",
    accountsIn: ["acme"],
  };

  it("is read whole, and by a reader from before the new fields", () => {
    // What a released app parses the answer with.
    const oldReader = z.object({
      all: z.boolean(),
      count: z.number().int().nonnegative(),
    });

    expect(gitlabProjectsResponseSchema.parse(full)).toEqual(full);
    expect(gitlabProjectsResponseReaderSchema.parse(full)).toEqual(full);
    expect(oldReader.parse(full)).toEqual(summary);
    expect(gitlabProjectsResponseReaderSchema.parse(summary)).toEqual(summary);
  });

  it.each(["refused", "stopped"] as const)(
    "reads more %s projects than the server may send",
    (field) => {
      const longer = {
        ...full,
        [field]: Array.from({ length: 21 }, () => full[field][0]),
      };

      expect(gitlabProjectsResponseSchema.safeParse(longer).success).toBe(
        false,
      );
      expect(gitlabProjectsResponseReaderSchema.parse(longer)).toEqual(longer);
    },
  );

  it("reads a reason from a later server as failed, which the writer refuses", () => {
    const later = {
      ...full,
      refused: [{ ...full.refused[0], reason: "suspended" }],
    };

    expect(gitlabProjectsResponseSchema.safeParse(later).success).toBe(false);
    expect(gitlabProjectsResponseReaderSchema.parse(later).refused).toEqual([
      { ...full.refused[0], reason: "failed" },
    ]);
  });

  it("refuses an unknown key inside a refused project, which the reader drops", () => {
    const newer = {
      ...full,
      refused: [{ ...full.refused[0], extra: true }],
    };

    expect(gitlabProjectsResponseSchema.safeParse(newer).success).toBe(false);
    expect(gitlabProjectsResponseReaderSchema.parse(newer)).toEqual(full);
  });
});

describe("the GitLab project choices", () => {
  it("accepts its exact shape", () => {
    expect(gitlabProjectChoicesResponseSchema.parse(choices)).toEqual(choices);
  });

  it.each([
    { place: "the answer", newer: { ...choices, extra: true } },
    {
      place: "a project",
      newer: { ...choices, projects: [{ ...project, extra: true }] },
    },
  ])("refuses an unknown field in $place, which the reader drops", (row) => {
    expect(
      gitlabProjectChoicesResponseSchema.safeParse(row.newer).success,
    ).toBe(false);
    expect(gitlabProjectChoicesResponseReaderSchema.parse(row.newer)).toEqual(
      choices,
    );
  });

  it("carries groups, which a reader from before them drops", () => {
    const group = { id: "9", name: "acme/payments", count: 4, selected: true };
    const grouped = { ...choices, groups: [group] };
    // What a released app parses the answer with.
    const oldReader = z.object({
      handle: z.string().min(1),
      all: z.boolean(),
      more: z.boolean(),
      projects: z.array(
        z.object({ id: z.string(), name: z.string(), selected: z.boolean() }),
      ),
    });

    expect(gitlabProjectChoicesResponseSchema.parse(grouped)).toEqual(grouped);
    expect(oldReader.parse(grouped)).toEqual(choices);
    expect(
      gitlabProjectChoicesResponseReaderSchema.parse({
        ...grouped,
        groups: [{ ...group, extra: true }],
      }),
    ).toEqual(grouped);
  });

  it("lists from none up to the limit for the server, and past it for the reader", () => {
    const accepts = (count: number) =>
      gitlabProjectChoicesResponseSchema.safeParse(choicesOf(count)).success;
    const longer = choicesOf(GITLAB_PROJECT_CHOICES_LIMIT + 1);

    expect(accepts(0)).toBe(true);
    expect(accepts(GITLAB_PROJECT_CHOICES_LIMIT)).toBe(true);
    expect(accepts(GITLAB_PROJECT_CHOICES_LIMIT + 1)).toBe(false);
    expect(gitlabProjectChoicesResponseReaderSchema.parse(longer)).toEqual(
      longer,
    );
  });

  it.each([
    { handle: "later-handle", read: true },
    { handle: "", read: false },
  ])(
    "refuses the handle '$handle' from the server; the reader takes it: $read",
    ({ handle, read }) => {
      const answer = { ...choices, handle };

      expect(gitlabProjectChoicesResponseSchema.safeParse(answer).success).toBe(
        false,
      );
      expect(
        gitlabProjectChoicesResponseReaderSchema.safeParse(answer).success,
      ).toBe(read);
    },
  );

  it.each([
    { length: 0, accepted: false },
    { length: 1024, accepted: true },
    { length: 1025, accepted: false },
  ])(
    "answers $accepted to a name of $length characters",
    ({ length, accepted }) => {
      const named = { ...project, name: "a".repeat(length) };

      expect(
        gitlabProjectChoicesResponseSchema.safeParse({
          ...choices,
          projects: [named],
        }).success,
      ).toBe(accepted);
    },
  );
});

describe("the GitLab projects save", () => {
  it.each([
    {
      title: "all projects",
      body: { handle: HANDLE, projects: { mode: "all" } },
    },
    { title: "one project", body: picked(["42"]) },
    {
      title: "only a group",
      body: {
        handle: HANDLE,
        projects: { mode: "picked", ids: [], groupIds: ["9"] },
      },
    },
    { title: "an id of 20 digits", body: picked(["1".repeat(20)]) },
    { title: "the most projects", body: picked(ids(GITLAB_PROJECT_LIMIT)) },
    {
      title: "nothing seen yet",
      body: { ...picked(["42"]), agreed: { projectIds: [], bots: 0 } },
    },
    {
      title: "the most projects agreed to",
      body: {
        ...picked(["42"]),
        agreed: { projectIds: ids(GITLAB_PROJECT_CHOICES_LIMIT), bots: 3 },
      },
    },
  ])("accepts $title", ({ body }) => {
    expect(gitlabProjectsSaveBodySchema.parse(body)).toEqual(body);
  });

  it.each([
    { title: "an unknown field", body: { ...picked(["42"]), extra: true } },
    {
      title: "ids beside all",
      body: { handle: HANDLE, projects: { mode: "all", ids: ["42"] } },
    },
    { title: "no ids", body: picked([]) },
    {
      title: "neither a project nor a group",
      body: {
        handle: HANDLE,
        projects: { mode: "picked", ids: [], groupIds: [] },
      },
    },
    {
      title: "more than the most projects",
      body: picked(ids(GITLAB_PROJECT_LIMIT + 1)),
    },
    { title: "an id with a leading zero", body: picked(["042"]) },
    { title: "an id with a non-digit", body: picked(["4a2"]) },
    { title: "an id of 21 digits", body: picked(["1".repeat(21)]) },
    {
      title: "a short handle",
      body: { ...picked(["42"]), handle: HANDLE.slice(1) },
    },
    {
      title: "a long handle",
      body: { ...picked(["42"]), handle: `${HANDLE}b` },
    },
    {
      title: "a handle that is not URL-safe",
      body: { ...picked(["42"]), handle: HANDLE.replace("_", "/") },
    },
    {
      title: "agreed as a plain list of ids",
      body: { ...picked(["42"]), agreed: ["42"] },
    },
    {
      title: "an agreed id that is not a project's",
      body: { ...picked(["42"]), agreed: { projectIds: ["042"], bots: 1 } },
    },
    {
      title: "more agreed to than a list holds",
      body: {
        ...picked(["42"]),
        agreed: {
          projectIds: ids(GITLAB_PROJECT_CHOICES_LIMIT + 1),
          bots: 1,
        },
      },
    },
    {
      title: "fewer than no bots",
      body: { ...picked(["42"]), agreed: { projectIds: [], bots: -1 } },
    },
    {
      title: "part of a bot",
      body: { ...picked(["42"]), agreed: { projectIds: [], bots: 1.5 } },
    },
  ])("refuses $title", ({ body }) => {
    expect(gitlabProjectsSaveBodySchema.safeParse(body).success).toBe(false);
  });
});

describe("the answer to a GitLab projects save", () => {
  const inUse = { projectIds: ["42"], bots: 1 };

  it.each([
    { title: "the count", answer: summary },
    { title: "the projects in use", answer: { inUse } },
  ])("accepts $title, as the reader does", ({ answer }) => {
    expect(gitlabProjectsSaveResponseSchema.parse(answer)).toEqual(answer);
    expect(gitlabProjectsSaveResponseReaderSchema.parse(answer)).toEqual(
      answer,
    );
  });

  it.each([
    { place: "the answer", newer: { inUse, extra: true } },
    { place: "the use", newer: { inUse: { ...inUse, extra: true } } },
  ])("refuses an unknown field in $place, which the reader drops", (row) => {
    expect(gitlabProjectsSaveResponseSchema.safeParse(row.newer).success).toBe(
      false,
    );
    expect(gitlabProjectsSaveResponseReaderSchema.parse(row.newer)).toEqual({
      inUse,
    });
  });

  it("asks about new projects no longer joining with no project in use", () => {
    const answer = { inUse: { projectIds: [], bots: 0, stopsNew: true } };

    expect(gitlabProjectsSaveResponseSchema.parse(answer)).toEqual(answer);
    expect(gitlabProjectsSaveResponseReaderSchema.parse(answer)).toEqual(
      answer,
    );
  });

  it.each([
    {
      title: "nothing at all",
      answer: { inUse: { projectIds: [], bots: 0, stopsNew: false } },
    },
    {
      title: "a bot with no project, though new ones stop",
      answer: { inUse: { projectIds: [], bots: 1, stopsNew: true } },
    },
    {
      title: "a project with no bot, though new ones stop",
      answer: { inUse: { ...inUse, bots: 0, stopsNew: true } },
    },
    { title: "no project", answer: { inUse: { ...inUse, projectIds: [] } } },
    { title: "no bot", answer: { inUse: { ...inUse, bots: 0 } } },
    {
      title: "nothing, with no word on new projects",
      answer: { inUse: { projectIds: [], bots: 0 } },
    },
  ])("refuses a use that names $title", ({ answer }) => {
    expect(
      gitlabProjectsSaveResponseReaderSchema.safeParse(answer).success,
    ).toBe(false);
  });
});

describe("the GitLab project search", () => {
  const body = (length: number) => ({
    handle: HANDLE,
    search: "a".repeat(length),
  });

  it.each([
    { title: "1 character", sent: body(1), accepted: false },
    { title: "2 characters", sent: body(2), accepted: true },
    { title: "255 characters", sent: body(255), accepted: true },
    { title: "256 characters", sent: body(256), accepted: false },
    {
      title: "a foreign field",
      sent: { ...body(2), extra: true },
      accepted: false,
    },
  ])("answers $accepted to a body of $title", ({ sent, accepted }) => {
    expect(gitlabProjectSearchBodySchema.safeParse(sent).success).toBe(
      accepted,
    );
  });

  it("answers up to the limit from the server, and past it to the reader", () => {
    const answerOf = (count: number) => ({
      projects: ids(count).map((id) => ({ id, name: "acme/web" })),
    });
    const longer = answerOf(GITLAB_PROJECT_SEARCH_LIMIT + 1);

    expect(
      gitlabProjectSearchResponseSchema.safeParse(
        answerOf(GITLAB_PROJECT_SEARCH_LIMIT),
      ).success,
    ).toBe(true);
    expect(gitlabProjectSearchResponseSchema.safeParse(longer).success).toBe(
      false,
    );
    expect(gitlabProjectSearchResponseReaderSchema.parse(longer)).toEqual(
      longer,
    );
  });
});

describe("the caller's own GitLab link", () => {
  it.each([
    {
      title: "a link with a username",
      answer: { linked: true, username: "s" },
    },
    { title: "a link without one", answer: { linked: true, username: null } },
    { title: "no link", answer: { linked: false, username: null } },
  ])("accepts $title", ({ answer }) => {
    expect(gitlabLinkResponseSchema.parse(answer)).toEqual(answer);
  });

  it("refuses an answer that doesn't say whether there is a link", () => {
    expect(
      gitlabLinkResponseReaderSchema.safeParse({ username: "s" }).success,
    ).toBe(false);
  });

  it("refuses an unknown field, which the reader drops", () => {
    const link = { linked: true, username: "s" };
    const newer = { ...link, extra: true };

    expect(gitlabLinkResponseSchema.safeParse(newer).success).toBe(false);
    expect(gitlabLinkResponseReaderSchema.parse(newer)).toEqual(link);
  });
});

describe("the 409 of a save over somebody else's change", () => {
  const conflict = {
    code: "revision_conflict",
    choices,
    changed: ["42"],
    changedGroups: ["9"],
  };

  it("carries the list as it is now, and the reader drops what it does not know", () => {
    const newer = {
      ...conflict,
      extra: true,
      choices: { ...choices, extra: true },
    };

    expect(gitlabProjectsChangedSchema.parse(conflict)).toEqual(conflict);
    expect(gitlabProjectsChangedSchema.safeParse(newer).success).toBe(false);
    expect(gitlabProjectsChangedReaderSchema.parse(newer)).toEqual(conflict);
  });
});

describe("the query of the GitLab projects left out", () => {
  it("reads the page from the address, from 1", () => {
    expect(gitlabProjectsLeftQuerySchema.parse({ page: "3" })).toEqual({
      page: 3,
    });
    expect(gitlabProjectsLeftQuerySchema.safeParse({ page: "0" }).success).toBe(
      false,
    );
  });
});
