import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  githubCommittedLinkSchema,
  githubNumericIdSchema,
  githubSelectionVersionSchema,
  githubUrlSchema,
} from "./connector-installs";

/**
 * The accounts a person can connect with their own GitHub user, and that
 * user's sign-in, both in one environment. Paths are under
 * `/api/v3/environments/:environmentId/connector-installs/github`.
 */

const names = lazySchema(() => z.array(z.string().min(1)));

const LISTED_ACCOUNT_STATES = [
  "connected",
  "available",
  /** A team needs an owner of the organization, and the viewer is none. */
  "owner_only",
  /** A request waits for an owner. */
  "waiting",
] as const;
const knownStates: ReadonlySet<string> = new Set(LISTED_ACCOUNT_STATES);
export const githubListedAccountStateSchema = lazySchema(() =>
  z.enum(LISTED_ACCOUNT_STATES),
);
export type GithubListedAccountState = z.infer<
  typeof githubListedAccountStateSchema
>;

export const githubListedAccountSchema = lazySchema(() =>
  z.strictObject({
    /** Null for a request: nothing is installed yet. */
    installationId: githubNumericIdSchema.nullable(),
    accountLogin: z.string().min(1).nullable(),
    /** GitHub's own word: `Organization` or `User`. */
    accountType: z.string().min(1).nullable(),
    repositorySelection: z.enum(["all", "selected"]).nullable(),
    repositoryCount: z.number().int().nonnegative().nullable(),
    state: githubListedAccountStateSchema,
    linkId: z.string().uuid().nullable(),
    /** The account's settings on GitHub. Null for who can't open them. */
    manageUrl: githubUrlSchema.nullable(),
    /** The viewer's other environments on the same installation, by name. */
    alsoIn: names,
  }),
);
export type GithubListedAccount = z.infer<typeof githubListedAccountSchema>;

/** `GET /accounts`. The account the person last came back from is first. */
export const githubAccountListSchema = lazySchema(() =>
  z.strictObject({
    login: z.string().min(1),
    version: githubSelectionVersionSchema,
    accounts: z.array(githubListedAccountSchema),
  }),
);
const listedAccountEntry = lazySchema(() =>
  z.union([
    githubListedAccountSchema.strip(),
    z
      .object({ state: z.string() })
      .refine(({ state }) => !knownStates.has(state))
      .transform(() => null),
  ]),
);
/** An account in a state this reader doesn't know is left out. */
export const githubAccountListReaderSchema = lazySchema(() =>
  githubAccountListSchema.strip().extend({
    accounts: z
      .array(listedAccountEntry)
      .transform((entries) => entries.filter((entry) => entry !== null)),
  }),
);
export type GithubAccountList = z.infer<typeof githubAccountListSchema>;

/** The most names one answer carries. */
export const GITHUB_REPOSITORY_NAMES_MAX = 300;

/** `GET /accounts/:installationId/repositories`. */
export const githubRepositoryNamesSchema = lazySchema(() =>
  z.strictObject({
    names: names.max(GITHUB_REPOSITORY_NAMES_MAX),
    /** The account has more than these. */
    more: z.boolean(),
    manageUrl: githubUrlSchema.nullable(),
    alsoIn: names,
  }),
);
export const githubRepositoryNamesReaderSchema = lazySchema(() =>
  githubRepositoryNamesSchema.strip().extend({ names }),
);
export type GithubRepositoryNames = z.infer<typeof githubRepositoryNamesSchema>;

/**
 * `GET /reach/:owner/:name`. Whether the repository is one of those an account
 * connected here gives the environment's bots.
 */
export const githubRepositoryReachSchema = lazySchema(() =>
  z.strictObject({ reached: z.boolean() }),
);
export const githubRepositoryReachReaderSchema = lazySchema(() =>
  githubRepositoryReachSchema.strip(),
);
export type GithubRepositoryReach = z.infer<typeof githubRepositoryReachSchema>;

const partialLossSchema = lazySchema(() =>
  z.strictObject({
    accountLogin: z.string().min(1),
    lost: z.number().int().positive(),
    total: z.number().int().positive(),
  }),
);
/** What this environment loses with a GitHub user, or by another in its place. */
export const githubSignInLossSchema = lazySchema(() =>
  z.strictObject({
    /** Accounts that go, or lose repositories nobody could count, by login. */
    accounts: names,
    /** Accounts that stay with fewer repositories. */
    partial: z.array(partialLossSchema),
    /** Requests that end, by the login of the account they are for. */
    requests: names,
    /** Bots stop recognizing the person on GitHub. */
    recognition: z.boolean(),
  }),
);
export const githubSignInLossReaderSchema = lazySchema(() =>
  githubSignInLossSchema.strip().extend({
    partial: z.array(partialLossSchema.strip()),
  }),
);
export type GithubSignInLoss = z.infer<typeof githubSignInLossSchema>;

/** `GET /sign-in/loss`: what Unlink ends, for the GitHub user it names. */
export const githubUnlinkLossSchema = lazySchema(() =>
  githubSignInLossSchema.extend({ login: z.string().min(1) }),
);
export const githubUnlinkLossReaderSchema = lazySchema(() =>
  githubSignInLossReaderSchema.extend({ login: z.string().min(1) }),
);
export type GithubUnlinkLoss = z.infer<typeof githubUnlinkLossSchema>;

/** `POST /accounts/connect`. The server asks GitHub again at the press. */
export const githubAccountConnectBodySchema = lazySchema(() =>
  z.strictObject({
    installationId: githubNumericIdSchema,
    version: githubSelectionVersionSchema,
  }),
);
export type GithubAccountConnectBody = z.infer<
  typeof githubAccountConnectBodySchema
>;
const nothingSelected = lazySchema(() =>
  z.strictObject({ tools: z.null(), install: z.null() }),
);
export const githubAccountConnectResponseSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("connected"),
    actionSnapshot: nothingSelected,
    githubLink: githubCommittedLinkSchema,
  }),
);
export const githubAccountConnectResponseReaderSchema = lazySchema(() =>
  githubAccountConnectResponseSchema.strip().extend({
    actionSnapshot: nothingSelected.strip(),
    githubLink: githubCommittedLinkSchema.strip(),
  }),
);
export type GithubAccountConnectResponse = z.infer<
  typeof githubAccountConnectResponseSchema
>;

/** Why one of these routes refuses, as its answer's `code`. */
export const githubAccountRefusalSchema = lazySchema(() =>
  z.enum([
    "github_removed",
    "github_suspended",
    "github_owner_required",
    "github_sign_in_required",
    "revision_conflict",
    "broker_unavailable",
    "github_unavailable",
  ]),
);
export type GithubAccountRefusal = z.infer<typeof githubAccountRefusalSchema>;

/** `POST /accounts/close` and `POST /sign-in/unlink`. */
export const githubSignInVersionBodySchema = lazySchema(() =>
  z.strictObject({ version: githubSelectionVersionSchema }),
);
export type GithubSignInVersionBody = z.infer<
  typeof githubSignInVersionBodySchema
>;
export const githubAccountsCloseResponseSchema = lazySchema(() =>
  z.strictObject({}),
);
export const githubAccountsCloseResponseReaderSchema = lazySchema(() =>
  githubAccountsCloseResponseSchema.strip(),
);
export const githubSignInUnlinkResponseSchema = lazySchema(() =>
  z.strictObject({ status: z.literal("unlinked") }),
);
export const githubSignInUnlinkResponseReaderSchema = lazySchema(() =>
  githubSignInUnlinkResponseSchema.strip(),
);
