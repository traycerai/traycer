import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The most projects one GitLab connection covers, and so the most a save names. */
export const GITLAB_PROJECT_LIMIT = 1_000;
/** The most projects a choices read lists: every one that is on, then GitLab's most recent. */
export const GITLAB_PROJECT_CHOICES_LIMIT = 1_100;
/** The most projects one search answers. */
export const GITLAB_PROJECT_SEARCH_LIMIT = 20;
/** The most refused and stopped projects a read names. */
export const GITLAB_PROJECT_TROUBLE_LIMIT = 20;
/** The projects on one page of those the connection has no room for. */
export const GITLAB_PROJECTS_LEFT_PAGE = 100;

const handle = lazySchema(() => z.string().regex(/^[A-Za-z0-9_-]{43}$/));
const projectId = lazySchema(() => z.string().regex(/^[1-9][0-9]{0,19}$/));

const projectName = lazySchema(() => z.string().min(1).max(1024));
const count = lazySchema(() => z.number().int().nonnegative());

/** Why a project isn't connected: too low a role in it, it no longer exists, or
 * GitLab failed. */
const gitlabProjectRefusalSchema = lazySchema(() =>
  z.enum(["role", "gone", "failed"]),
);
export type GitlabProjectRefusal = z.infer<typeof gitlabProjectRefusalSchema>;

function projectsSchema(reader: boolean) {
  function object<T extends z.ZodRawShape>(shape: T) {
    return reader ? z.object(shape) : z.strictObject(shape);
  }
  const trouble = { id: projectId, name: projectName };
  const troubleLimit = reader ? Infinity : GITLAB_PROJECT_TROUBLE_LIMIT;
  return object({
    all: z.boolean(),
    count,
    /** The first two things ticked. A group is `acme/payments (group)`. */
    names: z.array(z.string().min(1)).optional(),
    /** How many things are ticked. A group counts once. */
    picked: count.optional(),
    /** Null once every project is connected or refused. */
    progress: object({ done: count, total: count }).nullable().optional(),
    refused: z
      .array(
        object({
          ...trouble,
          reason: reader
            ? gitlabProjectRefusalSchema.catch("failed")
            : gitlabProjectRefusalSchema,
        }),
      )
      .max(troubleLimit)
      .optional(),
    /** GitLab switched their webhooks off. */
    stopped: z.array(object(trouble)).max(troubleLimit).optional(),
    /** Set when there are more projects than one connection covers. */
    left: object({ total: count, connected: count }).nullable().optional(),
    /** The GitLab username that connected it. */
    account: z.string().min(1).optional(),
    /** The root groups that hold a bot's account, which a Disconnect leaves. */
    accountsIn: z.array(z.string().min(1)).optional(),
  });
}

/**
 * The projects that are on. `all` also covers the ones created later. A server
 * from before the other fields leaves them out.
 */
export const gitlabProjectsResponseSchema = lazySchema(() =>
  projectsSchema(false),
);
export const gitlabProjectsResponseReaderSchema = lazySchema(() =>
  projectsSchema(true),
);
export type GitlabProjectsResponse = z.infer<
  typeof gitlabProjectsResponseSchema
>;

/** What a person is shown for a project whose name nobody can read. */
export const UNNAMED_GITLAB_PROJECT = "A project";

/** What a project is called where nobody can read its name. Never stored as one. */
export function unnamedGitlabProject(id: string): string {
  return `Project ${id}`;
}

/** `name` is the project's full path, such as `acme/web`. */
const gitlabProjectChoiceSchema = lazySchema(() =>
  z.strictObject({
    id: projectId,
    name: projectName,
    selected: z.boolean(),
  }),
);

/** A group to tick as a whole. `count` is its projects now; later ones join. */
export const gitlabGroupChoiceSchema = lazySchema(() =>
  z.strictObject({
    id: projectId,
    name: projectName,
    count,
    selected: z.boolean(),
  }),
);
export type GitlabGroupChoice = z.infer<typeof gitlabGroupChoiceSchema>;

/**
 * The list a person ticks. A save names it by `handle`. Each project appears
 * once. `selected` says whether that project is on now, also while `all` is
 * true. `more` says GitLab has projects the list leaves out, which `all`
 * covers too. A server that leaves `groups` out takes no group, no `stopsNew`
 * and no `knowsStopsNew` in a save.
 */
export const gitlabProjectChoicesResponseSchema = lazySchema(() =>
  z.strictObject({
    handle,
    all: z.boolean(),
    more: z.boolean(),
    projects: z
      .array(gitlabProjectChoiceSchema)
      .max(GITLAB_PROJECT_CHOICES_LIMIT),
    groups: z.array(gitlabGroupChoiceSchema).optional(),
  }),
);
/** Takes any handle and any number of projects, so a later server can change both. */
export const gitlabProjectChoicesResponseReaderSchema = lazySchema(() =>
  gitlabProjectChoicesResponseSchema.strip().extend({
    handle: z.string().min(1),
    projects: z.array(gitlabProjectChoiceSchema.strip()),
    groups: z.array(gitlabGroupChoiceSchema.strip()).optional(),
  }),
);
export type GitlabProjectChoicesResponse = z.infer<
  typeof gitlabProjectChoicesResponseSchema
>;

/**
 * The 409 of a save when somebody else changed the projects since its list was
 * read: the list as it is now, and the projects and groups they changed. An
 * older server answers only the code.
 */
export const GITLAB_PROJECTS_CHANGED = "revision_conflict";
export const gitlabProjectsChangedSchema = lazySchema(() =>
  z.strictObject({
    code: z.literal(GITLAB_PROJECTS_CHANGED),
    choices: gitlabProjectChoicesResponseSchema,
    changed: z.array(projectId),
    changedGroups: z.array(projectId),
  }),
);
export const gitlabProjectsChangedReaderSchema = lazySchema(() =>
  gitlabProjectsChangedSchema.strip().extend({
    choices: gitlabProjectChoicesResponseReaderSchema,
  }),
);
export type GitlabProjectsChanged = z.infer<typeof gitlabProjectsChangedSchema>;

/** Text a search takes: a part of a project's full path. */
export const gitlabProjectSearchTextSchema = lazySchema(() =>
  z.string().min(2).max(255),
);
/** Looks for projects that the list `handle` names leaves out. */
export const gitlabProjectSearchBodySchema = lazySchema(() =>
  z.strictObject({ handle, search: gitlabProjectSearchTextSchema }),
);
export type GitlabProjectSearchBody = z.infer<
  typeof gitlabProjectSearchBodySchema
>;

const gitlabFoundProjectSchema = lazySchema(() =>
  gitlabProjectChoiceSchema.omit({ selected: true }),
);
export type GitlabFoundProject = z.infer<typeof gitlabFoundProjectSchema>;
/**
 * Projects the list leaves out, most recently active first. A save with that
 * list's handle takes them too.
 */
export const gitlabProjectSearchResponseSchema = lazySchema(() =>
  z.strictObject({
    projects: z
      .array(gitlabFoundProjectSchema)
      .max(GITLAB_PROJECT_SEARCH_LIMIT),
  }),
);
/** Takes any number of projects, as the reader of the list does. */
export const gitlabProjectSearchResponseReaderSchema = lazySchema(() =>
  z.object({ projects: z.array(gitlabFoundProjectSchema.strip()) }),
);

const gitlabProjectSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("all") }),
    z
      .strictObject({
        mode: z.literal("picked"),
        ids: z.array(projectId).max(GITLAB_PROJECT_LIMIT),
        groupIds: z.array(projectId).max(GITLAB_PROJECT_LIMIT).optional(),
      })
      .refine(({ ids, groupIds }) => ids.length + (groupIds?.length ?? 0) > 0),
  ]),
);

/**
 * Saves the ticks of the list `handle` names. `agreed` is what the person saw
 * when they agreed to take unticked projects from the bots that use them: the
 * projects and the number of bots, none and 0 at first. A client that leaves
 * it out can't ask, so a project in use stays on. `agreed.stopsNew` agrees that
 * new projects no longer join, and `knowsStopsNew` that the client can ask it:
 * without it the save goes through as it always did.
 */
export const gitlabProjectsSaveBodySchema = lazySchema(() =>
  z.strictObject({
    handle,
    projects: gitlabProjectSelectionSchema,
    agreed: z
      .strictObject({
        projectIds: z.array(projectId).max(GITLAB_PROJECT_CHOICES_LIMIT),
        bots: z.number().int().nonnegative(),
        stopsNew: z.boolean().optional(),
      })
      .optional(),
    knowsStopsNew: z.literal(true).optional(),
  }),
);
export type GitlabProjectsSaveBody = z.infer<
  typeof gitlabProjectsSaveBodySchema
>;

/**
 * The unticked projects that bots still use, and how many bots do. `stopsNew`:
 * "All" or a group goes off, so new projects no longer join. Only a client that
 * `knowsStopsNew` is asked that, and then maybe with no project in use.
 */
const gitlabProjectsInUseSchema = lazySchema(() =>
  z
    .strictObject({
      projectIds: z.array(projectId),
      bots: count,
      stopsNew: z.boolean().optional(),
    })
    .refine(
      ({ projectIds, bots, stopsNew }) =>
        (projectIds.length > 0 && bots > 0) ||
        (projectIds.length === 0 && bots === 0 && stopsNew === true),
    ),
);
export type GitlabProjectsInUse = z.infer<typeof gitlabProjectsInUseSchema>;

/** With `inUse` nothing was saved: bots use a project the save takes off, and
 * `agreed` leaves out that project or some of the bots. */
export const gitlabProjectsSaveResponseSchema = lazySchema(() =>
  z.union([
    gitlabProjectsResponseSchema,
    z.strictObject({ inUse: gitlabProjectsInUseSchema }),
  ]),
);
export const gitlabProjectsSaveResponseReaderSchema = lazySchema(() =>
  z.union([
    gitlabProjectsResponseReaderSchema,
    z.object({ inUse: gitlabProjectsInUseSchema.strip() }),
  ]),
);
export type GitlabProjectsSaveResponse = z.infer<
  typeof gitlabProjectsSaveResponseSchema
>;

/** Asks GitLab again for a refused or a stopped project, or takes a refused one
 * off. Both answer the projects as they are then. */
export const gitlabProjectActionBodySchema = lazySchema(() =>
  z.strictObject({ id: projectId }),
);
export type GitlabProjectActionBody = z.infer<
  typeof gitlabProjectActionBodySchema
>;

/** Which of the projects left out to list. The first page is 1. */
export const gitlabProjectsLeftQuerySchema = lazySchema(() =>
  z.strictObject({
    search: gitlabProjectSearchTextSchema.optional(),
    page: z.coerce.number().int().min(1).max(10_000).optional(),
  }),
);
/** The projects a connection has no room for. `more`: there is a next page. */
export const gitlabProjectsLeftResponseSchema = lazySchema(() =>
  z.strictObject({
    projects: z.array(gitlabFoundProjectSchema).max(GITLAB_PROJECTS_LEFT_PAGE),
    more: z.boolean(),
  }),
);
export const gitlabProjectsLeftResponseReaderSchema = lazySchema(() =>
  z.object({
    projects: z.array(gitlabFoundProjectSchema.strip()),
    more: z.boolean(),
  }),
);
export type GitlabProjectsLeftResponse = z.infer<
  typeof gitlabProjectsLeftResponseSchema
>;

/**
 * The caller's own GitLab account in this environment. `username` is null
 * where they linked none, and on a link made before links kept the name.
 */
export const gitlabLinkResponseSchema = lazySchema(() =>
  z.strictObject({
    linked: z.boolean(),
    username: z.string().min(1).nullable(),
  }),
);
export const gitlabLinkResponseReaderSchema = lazySchema(() =>
  gitlabLinkResponseSchema.strip(),
);
export type GitlabLinkResponse = z.infer<typeof gitlabLinkResponseSchema>;
