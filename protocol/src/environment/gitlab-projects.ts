import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The most projects one GitLab connection covers, and so the most a save names. */
export const GITLAB_PROJECT_LIMIT = 1_000;
/** The most projects a choices read lists: every one that is on, then GitLab's most recent. */
export const GITLAB_PROJECT_CHOICES_LIMIT = 1_100;
/** The most projects one search answers. */
export const GITLAB_PROJECT_SEARCH_LIMIT = 20;

const handle = lazySchema(() => z.string().regex(/^[A-Za-z0-9_-]{43}$/));
const projectId = lazySchema(() => z.string().regex(/^[1-9][0-9]{0,19}$/));

/** How many projects are on. `all` also covers the ones created later. */
export const gitlabProjectsResponseSchema = lazySchema(() =>
  z.strictObject({
    all: z.boolean(),
    count: z.number().int().nonnegative(),
  }),
);
export const gitlabProjectsResponseReaderSchema = lazySchema(() =>
  gitlabProjectsResponseSchema.strip(),
);
export type GitlabProjectsResponse = z.infer<
  typeof gitlabProjectsResponseSchema
>;

/** What a project is called where nobody can read its name. Never stored as one. */
export function unnamedGitlabProject(id: string): string {
  return `Project ${id}`;
}

/** `name` is the project's full path, such as `acme/web`. */
const gitlabProjectChoiceSchema = lazySchema(() =>
  z.strictObject({
    id: projectId,
    name: z.string().min(1).max(1024),
    selected: z.boolean(),
  }),
);

/**
 * The list a person ticks. A save names it by `handle`. Each project appears
 * once. `selected` says whether that project is on now, also while `all` is
 * true. `more` says GitLab has projects the list leaves out, which `all`
 * covers too.
 */
export const gitlabProjectChoicesResponseSchema = lazySchema(() =>
  z.strictObject({
    handle,
    all: z.boolean(),
    more: z.boolean(),
    projects: z
      .array(gitlabProjectChoiceSchema)
      .max(GITLAB_PROJECT_CHOICES_LIMIT),
  }),
);
/** Takes any handle and any number of projects, so a later server can change both. */
export const gitlabProjectChoicesResponseReaderSchema = lazySchema(() =>
  gitlabProjectChoicesResponseSchema.strip().extend({
    handle: z.string().min(1),
    projects: z.array(gitlabProjectChoiceSchema.strip()),
  }),
);
export type GitlabProjectChoicesResponse = z.infer<
  typeof gitlabProjectChoicesResponseSchema
>;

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
    z.strictObject({
      mode: z.literal("picked"),
      ids: z.array(projectId).min(1).max(GITLAB_PROJECT_LIMIT),
    }),
  ]),
);

/**
 * Saves the ticks of the list `handle` names. `agreed` is what the person saw
 * when they agreed to take unticked projects from the bots that use them: the
 * projects and the number of bots, none and 0 at first. A client that leaves
 * it out can't ask, so a project in use stays on.
 */
export const gitlabProjectsSaveBodySchema = lazySchema(() =>
  z.strictObject({
    handle,
    projects: gitlabProjectSelectionSchema,
    agreed: z
      .strictObject({
        projectIds: z.array(projectId).max(GITLAB_PROJECT_CHOICES_LIMIT),
        bots: z.number().int().nonnegative(),
      })
      .optional(),
  }),
);
export type GitlabProjectsSaveBody = z.infer<
  typeof gitlabProjectsSaveBodySchema
>;

/** The unticked projects that bots still use, and how many bots do. */
const gitlabProjectsInUseSchema = lazySchema(() =>
  z.strictObject({
    projectIds: z.array(projectId).min(1),
    bots: z.number().int().positive(),
  }),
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
