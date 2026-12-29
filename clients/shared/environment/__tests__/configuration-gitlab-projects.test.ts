import { describe, expect, it } from "vitest";
import {
  changeGitlabProject,
  GitlabProjectsRefusal,
  readGitlabLink,
  readGitlabProjectChoices,
  readGitlabProjects,
  readGitlabProjectsLeft,
  removeGitlabLink,
  saveGitlabProjects,
  searchGitlabProjects,
} from "../configuration-gitlab-projects";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const GITLAB_URL =
  "https://authn.example.test/api/v3/environments/team-a/connector-services/gitlab";
const PROJECTS_URL = `${GITLAB_URL}/projects`;
const SAVE = {
  handle: "later-handle",
  projects: { mode: "picked" as const, ids: ["42"] },
};

function cloudAnswering(status: number, body: unknown) {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud: EnvironmentCloud = {
    ...createEnvironmentCloud("test-bearer"),
    transport: (request) => {
      requests.push(request);
      return Promise.resolve({ status, text: JSON.stringify(body) });
    },
  };
  return { cloud, requests };
}

describe("how many GitLab projects are on", () => {
  it("reads the answer and drops the fields it does not know", async () => {
    const { cloud } = cloudAnswering(200, { all: false, count: 3, extra: 1 });

    await expect(readGitlabProjects(cloud, "team-a")).resolves.toEqual({
      all: false,
      count: 3,
    });
  });

  it("is null on a server without the read", async () => {
    const { cloud } = cloudAnswering(404, { code: "not_found" });

    await expect(readGitlabProjects(cloud, "team-a")).resolves.toBeNull();
  });

  it("throws any other failure", async () => {
    const { cloud } = cloudAnswering(500, { code: "server_error" });

    await expect(readGitlabProjects(cloud, "team-a")).rejects.toBeInstanceOf(
      EnvironmentCloudError,
    );
  });
});

describe("the GitLab projects a save may name", () => {
  it("names the refusal of a connection that needs a new Connect", async () => {
    const { cloud } = cloudAnswering(409, {
      code: "connector_sign_in_required",
    });

    const read = readGitlabProjectChoices(cloud, "team-a");

    await expect(read).rejects.toBeInstanceOf(GitlabProjectsRefusal);
    await expect(read).rejects.toHaveProperty(
      "code",
      "connector_sign_in_required",
    );
  });

  it("throws a list GitLab could not answer as a plain failure", async () => {
    const { cloud } = cloudAnswering(503, {
      code: "connector_gitlab_projects_unavailable",
    });

    const read = readGitlabProjectChoices(cloud, "team-a");

    await expect(read).rejects.toBeInstanceOf(EnvironmentCloudError);
    await expect(read).rejects.not.toBeInstanceOf(GitlabProjectsRefusal);
  });
});

describe("saving the GitLab projects", () => {
  it("sends the body as given, a later server's handle included, and answers the count", async () => {
    const { cloud, requests } = cloudAnswering(200, { all: false, count: 1 });

    await expect(saveGitlabProjects(cloud, "team-a", SAVE)).resolves.toEqual({
      all: false,
      count: 1,
    });
    expect(
      requests.map(({ method, url, body }) => ({ method, url, body })),
    ).toEqual([{ method: "POST", url: PROJECTS_URL, body: SAVE }]);
  });

  it("answers which projects are in use when the server saved nothing", async () => {
    const inUse = { projectIds: ["42"], bots: 2 };
    const { cloud } = cloudAnswering(200, { inUse, extra: 1 });

    await expect(saveGitlabProjects(cloud, "team-a", SAVE)).resolves.toEqual({
      inUse,
    });
  });

  it.each(["revision_conflict", "connector_sign_in_required"])(
    "names the refusal %s",
    async (code) => {
      const { cloud } = cloudAnswering(409, { code });

      const save = saveGitlabProjects(cloud, "team-a", SAVE);

      await expect(save).rejects.toBeInstanceOf(GitlabProjectsRefusal);
      await expect(save).rejects.toHaveProperty("code", code);
    },
  );

  it("carries the list somebody else left, without what it does not know", async () => {
    const changed = {
      code: "revision_conflict",
      choices: {
        handle: "newer-handle",
        all: false,
        more: false,
        projects: [{ id: "42", name: "acme/web", selected: true }],
        groups: [{ id: "7", name: "acme/payments", count: 2, selected: false }],
      },
      changed: ["42"],
      changedGroups: ["7"],
    };
    const { cloud } = cloudAnswering(409, { ...changed, extra: 1 });

    await expect(
      saveGitlabProjects(cloud, "team-a", SAVE),
    ).rejects.toHaveProperty("changed", changed);
  });

  it("carries no list from a server that answers only the code", async () => {
    const { cloud } = cloudAnswering(409, { code: "revision_conflict" });

    await expect(
      saveGitlabProjects(cloud, "team-a", SAVE),
    ).rejects.toHaveProperty("changed", null);
  });

  it("throws a conflict it does not know as a plain failure", async () => {
    const { cloud } = cloudAnswering(409, { code: "another_conflict" });

    const save = saveGitlabProjects(cloud, "team-a", SAVE);

    await expect(save).rejects.toBeInstanceOf(EnvironmentCloudError);
    await expect(save).rejects.not.toBeInstanceOf(GitlabProjectsRefusal);
  });
});

describe("searching the GitLab projects a list leaves out", () => {
  const SEARCH = { handle: "later-handle", search: "acme" };
  const found = [{ id: "101", name: "acme/app-101" }];
  const run = (cloud: EnvironmentCloud) =>
    searchGitlabProjects(cloud, "team-a", SEARCH, new AbortController().signal);

  it("posts the handle and the text, and answers the projects", async () => {
    const { cloud, requests } = cloudAnswering(200, { projects: found });

    await expect(run(cloud)).resolves.toEqual(found);
    expect(
      requests.map(({ method, url, body }) => ({ method, url, body })),
    ).toEqual([
      { method: "POST", url: `${PROJECTS_URL}/choices/search`, body: SEARCH },
    ]);
  });

  it("drops the fields it does not know", async () => {
    const { cloud } = cloudAnswering(200, {
      projects: found.map((project) => ({ ...project, extra: 1 })),
      extra: 1,
    });

    await expect(run(cloud)).resolves.toEqual(found);
  });

  it.each([
    { title: "a server without the search", status: 404, body: {} },
    { title: "a list that is over", status: 409, body: {} },
    { title: "an answer it cannot read", status: 200, body: {} },
  ])("is null for $title", async ({ status, body }) => {
    const { cloud } = cloudAnswering(status, body);

    await expect(run(cloud)).resolves.toBeNull();
  });

  it.each([503, 429])("throws a %s", async (status) => {
    const { cloud } = cloudAnswering(status, { code: "refused" });

    await expect(run(cloud)).rejects.toBeInstanceOf(EnvironmentCloudError);
  });

  it("throws a request that failed", async () => {
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("test-bearer"),
      transport: () => Promise.reject(new Error("offline")),
    };

    await expect(run(cloud)).rejects.toBeInstanceOf(EnvironmentCloudError);
  });

  it("rejects as soon as it is aborted, and aborts the request", async () => {
    const sent = Promise.withResolvers<EnvironmentTransportRequest>();
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("test-bearer"),
      // Never answers, so only the abort can end the search.
      transport: (request) => {
        sent.resolve(request);
        return new Promise(() => {});
      },
    };
    const controller = new AbortController();
    const search = searchGitlabProjects(
      cloud,
      "team-a",
      SEARCH,
      controller.signal,
    );
    const request = await sent.promise;

    const reason = new DOMException("Replaced by a newer one.", "AbortError");
    controller.abort(reason);

    await expect(search).rejects.toBe(reason);
    expect(request.signal?.aborted).toBe(true);
  });
});

describe("a GitLab project that is refused or stopped", () => {
  it.each(["retry" as const, "drop" as const])(
    "posts %s with the project and answers the projects",
    async (action) => {
      const { cloud, requests } = cloudAnswering(200, { all: false, count: 1 });

      await expect(
        changeGitlabProject(cloud, "team-a", action, "42"),
      ).resolves.toEqual({ all: false, count: 1 });
      expect(
        requests.map(({ method, url, body }) => ({ method, url, body })),
      ).toEqual([
        {
          method: "POST",
          url: `${PROJECTS_URL}/${action}`,
          body: { id: "42" },
        },
      ]);
    },
  );

  it("names the refusal of a connection that needs a new Connect", async () => {
    const { cloud } = cloudAnswering(409, {
      code: "connector_sign_in_required",
    });

    await expect(
      changeGitlabProject(cloud, "team-a", "retry", "42"),
    ).rejects.toHaveProperty("code", "connector_sign_in_required");
  });
});

describe("the GitLab projects left out", () => {
  it.each([
    { search: null, query: "page=2" },
    { search: "acme/a b", query: "page=2&search=acme%2Fa+b" },
  ])("reads a page, searching for $search", async ({ search, query }) => {
    const page = { projects: [{ id: "101", name: "acme/app" }], more: true };
    const { cloud, requests } = cloudAnswering(200, page);

    await expect(
      readGitlabProjectsLeft(cloud, "team-a", 2, search),
    ).resolves.toEqual(page);
    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "GET", url: `${PROJECTS_URL}/left?${query}` },
    ]);
  });
});

describe("the caller's own GitLab link", () => {
  it.each([
    {
      title: "a link",
      status: 200,
      body: { linked: true, username: "sam" },
      link: { linked: true, username: "sam" },
    },
    {
      title: "a link that kept no username",
      status: 200,
      body: { linked: true, username: null },
      link: { linked: true, username: null },
    },
    {
      title: "no link",
      status: 200,
      body: { linked: false, username: null },
      link: null,
    },
    {
      title: "a server without the read",
      status: 404,
      body: {},
      link: null,
    },
  ])("reads $title", async ({ status, body, link }) => {
    const { cloud, requests } = cloudAnswering(status, body);

    await expect(readGitlabLink(cloud, "team-a")).resolves.toEqual(link);
    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "GET", url: `${GITLAB_URL}/link` },
    ]);
  });

  it("removes it with DELETE", async () => {
    const { cloud, requests } = cloudAnswering(200, {
      linked: false,
      username: null,
    });

    await removeGitlabLink(cloud, "team-a");

    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "DELETE", url: `${GITLAB_URL}/link` },
    ]);
  });

  it("throws when the server didn't remove it", async () => {
    const { cloud } = cloudAnswering(500, { code: "server_error" });

    await expect(removeGitlabLink(cloud, "team-a")).rejects.toBeInstanceOf(
      EnvironmentCloudError,
    );
  });
});
