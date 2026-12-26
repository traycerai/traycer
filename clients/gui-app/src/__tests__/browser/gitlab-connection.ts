import { z } from "zod";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { inGitlabGroup } from "@traycer/protocol/environment/gitlab-project-words";
import {
  gitlabProjectsSaveBodySchema,
  type GitlabProjectChoicesResponse,
  type GitlabProjectsResponse,
  type GitlabProjectsSaveBody,
} from "@traycer/protocol/environment/gitlab-projects";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";

const NAMES = [
  "web",
  "api",
  "mobile",
  "docs",
  "infra",
  "design",
  "billing",
  "search",
  "data",
  "ios",
  "android",
  "website",
];
const FOUND_ID = 900;
const LEFT_PAGE = 100;

interface Project {
  readonly id: string;
  readonly name: string;
}

const refused = (code: string): EnvironmentTransportAnswer => ({
  status: 409,
  text: JSON.stringify({ code }),
});

/**
 * GitLab's connection as the server holds it: `sam-acme` maintains the twelve
 * projects of the group `acme`, and every bot hears each connected one.
 */
export class GitlabConnection {
  projects: readonly Project[] = NAMES.map((name, index) => ({
    id: String(index + 1),
    name: `acme/${name}`,
  }));
  groups: readonly Project[] = [{ id: "1", name: "acme" }];
  all = true;
  picked: ReadonlySet<string> = new Set();
  pickedGroups: ReadonlySet<string> = new Set();
  /** GitLab has projects the list leaves out, which only a search finds. */
  more = false;
  linked = true;
  /** Null on a link made before links kept the name. */
  username: string | null = "sam-acme";
  shown: Partial<GitlabProjectsResponse> = {};
  /** What the next reads and saves of the list are answered with. */
  trouble: "unread" | "unsaved" | "changed" | null = null;
  bots = 3;
  private revision = 0;

  pick(...names: readonly string[]): void {
    this.all = false;
    this.picked = new Set(
      this.projects.flatMap(({ id, name }) =>
        names.includes(name) ? [id] : [],
      ),
    );
  }

  respond(
    method: string,
    route: string,
    query: URLSearchParams,
    body: unknown,
  ): EnvironmentTransportAnswer | null {
    switch (`${method} ${route}`) {
      case "GET projects":
        return jsonEnvironmentAnswer(this.answer());
      case "GET projects/choices":
        return this.trouble === "unread"
          ? { status: 503, text: "{}" }
          : jsonEnvironmentAnswer(this.choices());
      case "POST projects/choices/search":
        return jsonEnvironmentAnswer({
          projects: this.search(z.object({ search: z.string() }).parse(body)),
        });
      case "POST projects":
        return this.save(gitlabProjectsSaveBodySchema.parse(body));
      case "POST projects/retry":
      case "POST projects/drop":
        return this.settle(z.object({ id: z.string() }).parse(body).id);
      case "GET projects/left":
        return jsonEnvironmentAnswer(this.left(query));
      case "GET link":
        return jsonEnvironmentAnswer({
          linked: this.linked,
          username: this.linked ? this.username : null,
        });
      case "DELETE link":
        this.linked = false;
        return jsonEnvironmentAnswer({ linked: false, username: null });
      default:
        return null;
    }
  }

  private connected(): readonly Project[] {
    const groups = this.groups.filter(({ id }) => this.pickedGroups.has(id));
    return this.projects.filter(
      ({ id, name }) =>
        this.all || this.picked.has(id) || inGitlabGroup(name, groups),
    );
  }

  private answer(): GitlabProjectsResponse {
    const names = this.all
      ? []
      : [
          ...this.groups.flatMap(({ id, name }) =>
            this.pickedGroups.has(id) ? [`${name} (group)`] : [],
          ),
          ...this.projects.flatMap(({ id, name }) =>
            this.picked.has(id) ? [name] : [],
          ),
        ];
    return {
      all: this.all,
      count: this.connected().length,
      names: names.slice(0, 2),
      picked: names.length,
      progress: null,
      refused: [],
      stopped: [],
      left: null,
      account: "sam-acme",
      accountsIn: ["acme"],
      ...this.shown,
    };
  }

  private choices(): GitlabProjectChoicesResponse {
    const connected = new Set(this.connected().map(({ id }) => id));
    return {
      handle: String(this.revision).padStart(43, "h"),
      all: this.all,
      more: this.more,
      projects: this.projects.map(({ id, name }) => ({
        id,
        name,
        selected: connected.has(id),
      })),
      groups: this.groups.map(({ id, name }) => ({
        id,
        name,
        count: this.projects.filter((project) =>
          inGitlabGroup(project.name, [{ id, name }]),
        ).length,
        selected: this.pickedGroups.has(id),
      })),
    };
  }

  private search({ search }: { readonly search: string }): readonly Project[] {
    return this.more
      ? ["acme/legacy-billing", "acme/legacy-search"].flatMap((name, index) =>
          name.includes(search) ? [{ id: String(FOUND_ID + index), name }] : [],
        )
      : [];
  }

  private save(save: GitlabProjectsSaveBody): EnvironmentTransportAnswer {
    if (this.trouble === "unsaved") return { status: 503, text: "{}" };
    if (this.trouble === "changed") {
      // Somebody else connected one since the list was read.
      this.trouble = null;
      this.revision += 1;
      const added = this.projects.flatMap(({ id, name }) =>
        name === "acme/docs" ? [id] : [],
      );
      this.picked = new Set([...this.picked, ...added]);
      return {
        status: 409,
        text: JSON.stringify({
          code: "revision_conflict",
          choices: this.choices(),
          changed: added,
          changedGroups: [],
        }),
      };
    }
    if (save.handle !== this.choices().handle)
      return refused("revision_conflict");
    const before = this.connected();
    const was = {
      all: this.all,
      picked: this.picked,
      pickedGroups: this.pickedGroups,
    };
    this.all = save.projects.mode === "all";
    this.picked = new Set(
      save.projects.mode === "all" ? [] : save.projects.ids,
    );
    this.pickedGroups = new Set(
      save.projects.mode === "all" ? [] : save.projects.groupIds,
    );
    const now = new Set(this.connected().map(({ id }) => id));
    const off = before.flatMap(({ id }) => (now.has(id) ? [] : [id]));
    const stopsNew =
      (was.all && !this.all) ||
      [...was.pickedGroups].some(
        (id) => !this.all && !this.pickedGroups.has(id),
      );
    const agreed = new Set(save.agreed?.projectIds);
    if (
      this.bots > 0 &&
      (off.some((id) => !agreed.has(id)) ||
        (stopsNew && save.agreed?.stopsNew !== true))
    ) {
      Object.assign(this, was);
      return jsonEnvironmentAnswer({
        inUse: {
          projectIds: off,
          bots: off.length === 0 ? 0 : this.bots,
          ...(stopsNew && { stopsNew }),
        },
      });
    }
    this.revision += 1;
    return jsonEnvironmentAnswer(this.answer());
  }

  /** GitLab takes the project this time, or it goes off. */
  private settle(id: string): EnvironmentTransportAnswer {
    this.shown = {
      ...this.shown,
      refused: this.shown.refused?.filter((project) => project.id !== id),
      stopped: this.shown.stopped?.filter((project) => project.id !== id),
    };
    return jsonEnvironmentAnswer(this.answer());
  }

  private left(query: URLSearchParams) {
    const { total, connected } = this.shown.left ?? { total: 0, connected: 0 };
    const start = (Number(query.get("page") ?? "1") - 1) * LEFT_PAGE;
    const matching = Array.from({ length: total - connected }, (_, index) => ({
      id: String(2_000 + index),
      name: `acme/archive-${String(index + 1)}`,
    })).filter(({ name }) => name.includes(query.get("search") ?? ""));
    return {
      projects: matching.slice(start, start + LEFT_PAGE),
      more: matching.length > start + LEFT_PAGE,
    };
  }
}
