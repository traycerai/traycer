import { z } from "zod";
import { linearNamingUrlSchema } from "./connector-linear-app";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorBotAddressSchema,
  connectorBotKeySchema,
} from "./connector-bot-settings";
import { CONNECTOR_CATALOGUE } from "./connector-catalogue";
import {
  gitlabGroupChoiceSchema,
  gitlabProjectSearchTextSchema,
} from "./gitlab-projects";
import {
  connectorInstallDiscordBotSchema,
  connectorServiceActionSnapshotSchema,
  connectorServiceActionSnapshotReaderSchema,
  githubCommittedLinkSchema,
  githubConnectTripSchema,
  githubRefusalNames,
  isSentryOrganizationInstall,
  validGithubRefusal,
} from "./connector-installs";
import {
  githubSignInLossReaderSchema,
  githubSignInLossSchema,
} from "./github-accounts";

export const connectorReturnProviderSchema = lazySchema(() =>
  z.enum([
    "slack",
    "discord",
    "linear",
    "gitlab",
    "jira",
    "pagerduty",
    "teams",
    "sentry",
    "github",
    "mcp",
  ]),
);
export type ConnectorReturnProvider = z.infer<
  typeof connectorReturnProviderSchema
>;

export function isFixedMcpCatalogueId(catalogueId: string): boolean {
  // GitHub tools come from the managed App link even on older fixed-client catalogues.
  if (catalogueId === "github") return false;
  for (const entry of CONNECTOR_CATALOGUE) {
    if (entry.id === catalogueId && entry.signIn === "browser_fixed_client")
      return true;
  }
  return false;
}

export const connectorReturnCapabilitiesSchema = lazySchema(() =>
  z.strictObject({
    version: z.literal(1),
    providers: z.array(connectorReturnProviderSchema),
    fixedMcpCatalogueIds: z.array(z.string().refine(isFixedMcpCatalogueId)),
    /** One browser trip can collect the tools and the events approval. */
    continuesToEvents: z.literal(true).optional(),
    /** The start takes the bot a GitLab Connect was begun from. */
    startsForBot: z.literal(true).optional(),
    /** Reads `discord` in a selection, and connects one server beside another. */
    discordBots: z.literal(true).optional(),
    /** A bot can have its own app in Teams, so a trip may name `teamsApproval`. */
    teamsOwnApps: z.literal(true).optional(),
  }),
);
// An older app may see an additional provider, but cannot start it.
export const connectorReturnCapabilitiesReaderSchema = lazySchema(() =>
  connectorReturnCapabilitiesSchema.strip().extend({
    providers: z.array(z.string().min(1)),
    fixedMcpCatalogueIds: z.array(z.string().min(1)),
    continuesToEvents: z.literal(true).optional().catch(undefined),
    startsForBot: z.literal(true).optional().catch(undefined),
    discordBots: z.literal(true).optional().catch(undefined),
    teamsOwnApps: z.literal(true).optional().catch(undefined),
  }),
);
export type ConnectorReturnCapabilities = z.infer<
  typeof connectorReturnCapabilitiesSchema
>;

export const connectorReturnAttemptIdSchema = lazySchema(() =>
  z.uuidv4().lowercase(),
);
export type ConnectorReturnAttemptId = z.infer<
  typeof connectorReturnAttemptIdSchema
>;
export const connectorReturnPurposeSchema = lazySchema(() =>
  z.enum(["install", "person-link", "tools"]),
);
export type ConnectorReturnPurpose = z.infer<
  typeof connectorReturnPurposeSchema
>;

// The last two bits of the final unpadded base64url digit must be zero.
const proofBytes = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
);
const expiresAtMs = lazySchema(() => z.number().int().positive());
const selectionVersion = lazySchema(() => z.string().regex(/^[a-f0-9]{64}$/));
const scheme = lazySchema(() =>
  z.string().regex(/^traycer(?:-staging|-dev(?:-[a-z0-9][a-z0-9-]{0,63})?)?$/),
);

/**
 * The provider of the second approval, for a service whose tools and events are
 * approved apart. Null for every other service.
 */
export function continuesToEventsProvider(
  catalogueId: string | null,
): "linear" | "gitlab" | "sentry" | "jira" | null {
  switch (catalogueId) {
    case "linear":
    case "gitlab":
    case "sentry":
      return catalogueId;
    case "atlassian":
      return "jira";
    default:
      return null;
  }
}

/**
 * What a trip for bots' own Teams apps asks Microsoft for. `full`: a Global
 * administrator's approval for every bot, then the person's own sign-in.
 * `submit`: this person may send bots in. `sign_in`: only the sign-in that is
 * missing, with a choice of account.
 */
export const teamsApprovalSchema = lazySchema(() =>
  z.enum(["full", "submit", "sign_in"]),
);
export type TeamsApproval = z.infer<typeof teamsApprovalSchema>;

export const connectorReturnSelectionSchema = lazySchema(() =>
  z
    .strictObject({
      catalogueId: z.string().min(1).nullable(),
      part: z.enum(["events", "combined", "tools", "person"]),
      offer: z.strictObject({
        tools: z.enum(["connected", "disconnected"]).nullable(),
        events: z
          .enum(["connected", "disconnected", "awaiting_approval"])
          .nullable(),
      }),
      actionSnapshot: connectorServiceActionSnapshotSchema,
      serverId: z.uuid().nullable(),
      selectionVersion: selectionVersion.optional(),
      /** Connects this link's GitHub account or refuses. Without it, any. */
      githubLinkId: z.uuid().optional(),
      github: githubConnectTripSchema.optional(),
      /** Asks the server to go on to the events approval in the same browser. */
      continueTo: z.literal("events").optional(),
      /**
       * The bot this install completes: its waiting row, and its name for the
       * browser's pages. `actionSnapshot.install` names the Discord server to
       * install in again, and null lets the person pick one. Send it only to a
       * service with the `discordBots` capability: any other refuses it.
       */
      discord: connectorInstallDiscordBotSchema.optional(),
      /** The trip connects bots' own apps, and answers with no install. */
      teamsApproval: teamsApprovalSchema.optional(),
      /** The bot whose row began it, which hears an administrator's answer. */
      botAddress: connectorBotAddressSchema.optional(),
    })
    .refine((selection) => {
      const { catalogueId, part, offer, actionSnapshot, serverId } = selection;
      if (
        selection.discord !== undefined &&
        (catalogueId !== "discord" || part !== "events")
      )
        return false;
      if (
        selection.teamsApproval !== undefined &&
        (catalogueId !== "teams" || part !== "events")
      )
        return false;
      if (
        selection.botAddress !== undefined &&
        selection.teamsApproval === undefined
      )
        return false;
      if (catalogueId === "github") {
        return (
          (part === "events"
            ? selection.github === undefined ||
              selection.githubLinkId === undefined
            : part === "person" &&
              selection.github === undefined &&
              selection.githubLinkId === undefined) &&
          selection.selectionVersion !== undefined &&
          serverId === null &&
          offer.tools === null &&
          offer.events !== null &&
          actionSnapshot.tools === null &&
          actionSnapshot.install === null
        );
      }
      if (
        selection.selectionVersion !== undefined ||
        selection.githubLinkId !== undefined ||
        selection.github !== undefined
      )
        return false;
      if (part === "person") {
        // Slack's own page says who a person is in the connected workspace.
        return (
          catalogueId === "slack" &&
          serverId === null &&
          offer.events === "connected" &&
          actionSnapshot.install !== null
        );
      }
      const combined =
        catalogueId === "slack" &&
        offer.tools !== null &&
        offer.events !== null;
      if ((part === "combined") !== combined) return false;
      if (part === "tools") {
        return (
          serverId !== null &&
          serverId === actionSnapshot.tools?.serverId &&
          offer.tools !== null
        );
      }
      if (serverId !== null || catalogueId === null) return false;
      return offer.events !== null;
    }),
);
export type ConnectorReturnSelection = z.infer<
  typeof connectorReturnSelectionSchema
>;

// A later server's field must not cost the app its second approval.
const connectorReturnSelectionReaderSchema = lazySchema(() =>
  connectorReturnSelectionSchema.strip().safeExtend({
    offer: connectorReturnSelectionSchema.shape.offer.strip(),
    actionSnapshot: connectorServiceActionSnapshotReaderSchema,
  }),
);

/**
 * Whether tools sign-in may ask for the events approval in the same trip. An
 * abandoned trip leaves events awaiting approval. Sentry's own approval looks
 * the same, so only a disconnected Sentry may ask.
 */
export function canContinueToEvents({
  catalogueId,
  part,
  offer,
}: ConnectorReturnSelection): boolean {
  return (
    part === "tools" &&
    continuesToEventsProvider(catalogueId) !== null &&
    (offer.events === "disconnected" ||
      (offer.events === "awaiting_approval" && catalogueId !== "sentry"))
  );
}

export const connectorReturnPrepareBodySchema = lazySchema(() =>
  z
    .strictObject({
      attemptId: connectorReturnAttemptIdSchema,
      challenge: proofBytes,
      scheme: scheme.nullable(),
      purpose: connectorReturnPurposeSchema,
      selection: connectorReturnSelectionSchema,
    })
    .refine(({ purpose, selection }) => {
      if (selection.continueTo !== undefined && !canContinueToEvents(selection))
        return false;
      if (purpose === "tools") return selection.part === "tools";
      if (purpose === "person-link") return selection.part === "person";
      return selection.part === "events" || selection.part === "combined";
    }),
);
export type ConnectorReturnPrepareBody = z.infer<
  typeof connectorReturnPrepareBodySchema
>;

export const connectorReturnPrepareResponseSchema = lazySchema(() =>
  z.strictObject({ attemptId: connectorReturnAttemptIdSchema, expiresAtMs }),
);
export const connectorReturnPrepareResponseReaderSchema = lazySchema(() =>
  connectorReturnPrepareResponseSchema.strip(),
);
export type ConnectorReturnPrepareResponse = z.infer<
  typeof connectorReturnPrepareResponseSchema
>;

export const connectorReturnStartBodySchema = lazySchema(() =>
  z.strictObject({
    attemptId: connectorReturnAttemptIdSchema,
    verifier: proofBytes,
    /**
     * The bot a GitLab Connect was begun from, which is on GitLab once it ends.
     * Sent only to a server whose capabilities say `startsForBot`.
     */
    forBot: connectorBotKeySchema.optional(),
  }),
);
export type ConnectorReturnStartBody = z.infer<
  typeof connectorReturnStartBodySchema
>;

export const connectorReturnStatusBodySchema = lazySchema(() =>
  z.strictObject({ verifier: proofBytes }),
);
export type ConnectorReturnStatusBody = z.infer<
  typeof connectorReturnStatusBodySchema
>;
export const connectorReturnCancelBodySchema = connectorReturnStatusBodySchema;
export type ConnectorReturnCancelBody = ConnectorReturnStatusBody;

export const connectorReturnRelaunchBodySchema = lazySchema(() =>
  connectorReturnStatusBodySchema.extend({ phaseId: z.uuid() }),
);
export type ConnectorReturnRelaunchBody = z.infer<
  typeof connectorReturnRelaunchBodySchema
>;

const manualCode = lazySchema(() =>
  z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/),
);
export const connectorReturnPreviewBodySchema = lazySchema(() =>
  connectorReturnRelaunchBodySchema.extend({ code: manualCode }),
);
export type ConnectorReturnPreviewBody = z.infer<
  typeof connectorReturnPreviewBodySchema
>;

export const connectorReturnRedeemBodySchema = lazySchema(() =>
  connectorReturnStatusBodySchema.extend({
    proof: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("receipt"), receipt: proofBytes }),
      z.strictObject({
        kind: z.literal("code"),
        code: manualCode,
        phaseId: z.uuid(),
      }),
    ]),
  }),
);
export type ConnectorReturnRedeemBody = z.infer<
  typeof connectorReturnRedeemBodySchema
>;

export const connectorReturnChooseBodySchema = lazySchema(() =>
  connectorReturnRelaunchBodySchema.extend({
    choice: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("jira"), cloudId: z.string().min(1) }),
      z.strictObject({
        kind: z.literal("github"),
        installationId: z.string().min(1),
      }),
      z.strictObject({ kind: z.literal("github-another") }),
      /** Yes to `github-switch`. Cancelling the attempt keeps the user. */
      z.strictObject({ kind: z.literal("github-switch") }),
    ]),
  }),
);
export type ConnectorReturnChooseBody = z.infer<
  typeof connectorReturnChooseBodySchema
>;

function isHttpsUrl(value: string, allowFragment: boolean): boolean {
  const disallowed = allowFragment ? /[\s\\]/ : /[\s\\#]/;
  const hostTail = allowFragment
    ? /^https:\/\/[^/?#@]+(?:[/?#]|$)/i
    : /^https:\/\/[^/?#@]+(?:[/?]|$)/i;
  if (!hostTail.test(value) || disallowed.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

const httpsUrl = lazySchema(() =>
  z
    .string()
    .max(8192)
    .refine((value) => isHttpsUrl(value, false)),
);
const httpsUrlWithFragment = lazySchema(() =>
  z
    .string()
    .max(8192)
    .refine((value) => isHttpsUrl(value, true)),
);
const refusalKey = lazySchema(() =>
  z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
);

export const connectorReturnErrorSchema = lazySchema(() =>
  z.strictObject({
    statusCode: z.number().int().min(400).max(599),
    error: z.string(),
    code: refusalKey,
    reason: refusalKey.optional(),
  }),
);
export const connectorReturnErrorReaderSchema = lazySchema(() =>
  connectorReturnErrorSchema.strip().omit({ error: true }),
);

const githubLogin = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
);

// The second approval, collected in the same browser as the tools. The proof
// that claimed the first attempt claims this one too.
function nextSchema(reader: boolean) {
  const shape = {
    attemptId: connectorReturnAttemptIdSchema,
    provider: z.enum(["linear", "gitlab", "jira", "sentry"]),
    selection: reader
      ? connectorReturnSelectionReaderSchema
      : connectorReturnSelectionSchema,
  };
  return (reader ? z.object(shape) : z.strictObject(shape)).refine(
    ({ provider, selection }) =>
      selection.part === "events" &&
      continuesToEventsProvider(selection.catalogueId) === provider,
  );
}

/** The accounts that a refusal is about, by name: the one that signed in and,
 * when it is another one, the one that the bots use. A reader that can't read
 * them shows the refusal without them. */
function refusedAccountsSchema(reader: boolean) {
  const shape = {
    signedIn: z.string().min(1),
    connected: z.string().min(1).optional(),
  };
  return reader
    ? z.object(shape).optional().catch(undefined)
    : z.strictObject(shape).optional();
}

const connectorReturnNextSchema = lazySchema(() => nextSchema(false));
const connectorReturnNextReaderSchema = lazySchema(() => nextSchema(true));

// Project at every depth. A future field in a picker entry must not
// reach the app's stored view of the attempt.
function resultSchema(reader: boolean) {
  function object<T extends z.ZodRawShape>(shape: T) {
    return reader ? z.object(shape) : z.strictObject(shape);
  }
  const login = reader
    ? githubLogin.optional().catch(undefined)
    : githubLogin.optional();
  const label = z.string().min(1).optional();
  const shownLabel = reader ? label.catch(undefined) : label;
  return z.discriminatedUnion("kind", [
    object({
      kind: z.literal("authorize"),
      url: httpsUrl,
      launchNonce: proofBytes,
      authorizationEndpoint: httpsUrl.optional(),
    }),
    object({
      kind: z.literal("waiting"),
      /** What the person has approved so far, before a second approval. */
      workspaceLabel: shownLabel,
    }),
    object({
      kind: z.literal("preview"),
      workspaceLabel: z.string().min(1).nullable(),
    }),
    object({ kind: z.literal("pending") }),
    object({ kind: z.literal("awaiting_approval") }),
    object({ kind: z.literal("cancelled") }),
    object({
      kind: z.literal("refused"),
      code: refusalKey,
      reason: refusalKey.nullable(),
      linkedLogin: login,
      signedInLogin: login,
      accountLogin: login,
      /** The workspace or organization that was refused. */
      workspaceLabel: shownLabel,
      /** What an admin opens to approve Traycer, for a person to send on. */
      approvalUrl: reader
        ? httpsUrlWithFragment.optional().catch(undefined)
        : httpsUrlWithFragment.optional(),
      accounts: refusedAccountsSchema(reader),
    }).refine((value) => reader || validGithubRefusal(value.code, value)),
    object({
      kind: z.literal("connected"),
      actionSnapshot: reader
        ? connectorServiceActionSnapshotReaderSchema
        : connectorServiceActionSnapshotSchema,
      githubLink: (reader
        ? githubCommittedLinkSchema.strip()
        : githubCommittedLinkSchema
      ).nullable(),
      next: reader
        ? connectorReturnNextReaderSchema.optional().catch(undefined)
        : connectorReturnNextSchema.optional(),
    }).refine(
      ({ githubLink, actionSnapshot, next }) =>
        (githubLink === null ||
          (actionSnapshot.install === null && actionSnapshot.tools === null)) &&
        (reader || next === undefined || actionSnapshot.tools !== null),
    ),
    object({ kind: z.literal("linked") }),
    object({
      kind: z.literal("choose-site"),
      sites: z
        .array(
          object({
            cloudId: z.string().min(1),
            name: z.string().min(1),
            url: httpsUrl,
          }),
        )
        .min(1),
    }),
    /** Signed in. The app opens the account list. */
    object({ kind: z.literal("github-accounts") }),
    /** The person came back as another GitHub user, and something would go. */
    object({
      kind: z.literal("github-switch"),
      from: z.string().min(1),
      to: z.string().min(1),
      loss: reader ? githubSignInLossReaderSchema : githubSignInLossSchema,
    }),
  ]);
}

export const connectorReturnResultSchema = lazySchema(() =>
  resultSchema(false),
);
const connectorReturnResultReaderSchema = lazySchema(() => resultSchema(true));
export type ConnectorReturnResult = z.infer<typeof connectorReturnResultSchema>;
export const connectorReturnEnvelopeSchema = lazySchema(() =>
  z.strictObject({
    attemptId: connectorReturnAttemptIdSchema,
    phaseId: z.uuid(),
    expiresAtMs,
    result: connectorReturnResultSchema,
  }),
);
export const connectorReturnEnvelopeReaderSchema = lazySchema(() =>
  connectorReturnEnvelopeSchema.strip().extend({
    result: connectorReturnResultReaderSchema.transform((result) => {
      if (result.kind !== "refused") return result;
      const { linkedLogin, signedInLogin, accountLogin, ...refusal } = result;
      const names = githubRefusalNames(result.code);
      return {
        ...refusal,
        ...(linkedLogin && names.includes("linkedLogin") && { linkedLogin }),
        ...(signedInLogin &&
          names.includes("signedInLogin") && { signedInLogin }),
        ...(accountLogin && names.includes("accountLogin") && { accountLogin }),
      };
    }),
  }),
);
export type ConnectorReturnEnvelope = z.infer<
  typeof connectorReturnEnvelopeSchema
>;

/** Why a connection was refused, as the return page says it. */
export const connectorReturnCauseSchema = lazySchema(() =>
  z.enum([
    /** The service said no and gave no better reason. */
    "service_refused",
    /** The person's role in the service can't add apps. */
    "service_permission",
    "service_down",
    /** The person can't change connectors in this environment. */
    "no_access",
    /** This account of the service belongs to another Traycer account. */
    "other_account",
    /** Another environment has this workspace. */
    "taken",
    /** Traycer failed. */
    "internal",
  ]),
);
export type ConnectorReturnCause = z.infer<typeof connectorReturnCauseSchema>;

/**
 * What the browser that came back from a service is told. Only the return page
 * reads these answers. No app or host does.
 *
 * The names, the cause and the reference are only shown. An authn that predates
 * them leaves them out, and none is named for an attempt opened from a copied
 * link. The reader drops one it can't read: a label must never cost the person
 * the receipt beside it.
 */
function browserAnswerShapes(reader: boolean) {
  function object<T extends z.ZodRawShape>(shape: T) {
    return reader ? z.object(shape) : z.strictObject(shape);
  }
  function shown<T extends z.ZodType>(schema: T) {
    return reader ? schema.optional().catch(undefined) : schema.optional();
  }
  const label = z.string().min(1).nullable();
  const names = {
    /** The workspace, account, site or organization approved. */
    workspaceLabel: shown(label),
    environmentName: shown(label),
    /** The bot the install was started for. */
    botName: shown(label),
    /** A custom connector's own name. */
    connectorName: shown(label),
    catalogueId: shown(label),
  };
  /**
   * For `<scheme>://connector/retry#<attemptId>`, which has the app start the
   * attempt again. Only for the browser bound to the attempt, and only when the
   * app that started it understands the link.
   */
  const retry = shown(
    object({ scheme, attemptId: connectorReturnAttemptIdSchema }),
  );
  /**
   * The page can make a message for an admin of the Discord server: `for-return`
   * of the admin's link. Only for the browser bound to the attempt.
   */
  const adminMessage = shown(z.literal(true));
  const refused = object({
    kind: z.literal("refused"),
    code: refusalKey,
    reason: shown(refusalKey.nullable()),
    cause: shown(connectorReturnCauseSchema.nullable()),
    /** What a person quotes to support, such as `7F3A-91C2`. */
    reference: shown(z.string().regex(/^[0-9A-F]{4}-[0-9A-F]{4}$/)),
    /** Where the service's own admin can approve Traycer. */
    approvalUrl: shown(httpsUrlWithFragment),
    accounts: refusedAccountsSchema(reader),
    message: z.string().optional(),
    /** The way back to the app. Only for the browser bound to the attempt. */
    scheme: scheme.nullable().optional(),
    attemptId: connectorReturnAttemptIdSchema.optional(),
    receipt: proofBytes.optional(),
    retry,
    adminMessage,
    ...names,
  });
  return { object, shown, label, names, retry, adminMessage, refused };
}

const organizationState = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{43}$/),
);
/** `POST /api/connector-returns/organization`: the `id` the person chose. */
export const connectorReturnOrganizationBodySchema = lazySchema(() =>
  z.strictObject({
    state: organizationState,
    organization: z.string().min(1).max(64),
  }),
);
export type ConnectorReturnOrganizationBody = z.infer<
  typeof connectorReturnOrganizationBodySchema
>;

function receiveAnswerSchema(reader: boolean) {
  const { object, shown, names, retry, refused } = browserAnswerShapes(reader);
  const projects = z.nullable(
    object({
      items: z.array(object({ id: z.string(), name: z.string() })),
      more: z.boolean(),
    }),
  );
  return z.discriminatedUnion("kind", [
    object({ kind: z.literal("continue"), url: httpsUrl }),
    object({
      kind: z.literal("return"),
      scheme: scheme.nullable(),
      attemptId: connectorReturnAttemptIdSchema,
      receipt: proofBytes,
      code: manualCode,
      expiresAtMs,
      copied: z.boolean(),
      /** An admin still has to approve what this connection asks for. */
      approved: shown(z.literal(false)),
      message: z.string().optional(),
      retry,
      ...names,
    }),
    object({
      kind: z.literal("choose-projects"),
      /** `null` where no app started the attempt: the page offers none. */
      scheme: scheme.nullable().optional(),
      attemptId: connectorReturnAttemptIdSchema,
      /** Null when GitLab's list could not be read. Nothing goes on without it.
       * The reader takes one that is left out the same way. */
      projects: reader ? projects.default(null) : projects,
      /** The GitLab username that signed in. */
      account: shown(z.string().min(1)),
      groups: shown(
        z.array(
          reader ? gitlabGroupChoiceSchema.strip() : gitlabGroupChoiceSchema,
        ),
      ),
      /** The choice from before a Disconnect, else "All". A `selected` project
       * is always among `projects.items`. */
      all: shown(z.boolean()),
      selected: shown(z.array(z.string())),
      /** Names of the connected projects this account can't keep. */
      loses: shown(z.array(z.string().min(1))),
      expiresAtMs,
      retry,
      ...names,
    }),
    object({
      kind: z.literal("choose-organization"),
      /** `null` where no app started the attempt: the page offers none. */
      scheme: scheme.nullable().optional(),
      state: organizationState,
      organizations: z
        .array(
          object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(255),
            slug: z.string().min(1).max(100),
          }),
        )
        .min(1),
      expiresAtMs,
      retry,
      ...names,
    }),
    refused,
  ]);
}
/**
 * `POST /api/connector-returns/receive`, and `projects` and `organization`
 * after a choice. A page that can offer the choice asks with `?projects=1` or
 * `?organizations=1`: any other page can't read that answer.
 */
export const connectorReturnReceiveAnswerSchema = lazySchema(() =>
  receiveAnswerSchema(false),
);
export const connectorReturnReceiveAnswerReaderSchema = lazySchema(() =>
  receiveAnswerSchema(true),
);
export type ConnectorReturnReceiveAnswer = z.infer<
  typeof connectorReturnReceiveAnswerSchema
>;

/**
 * The calls of the page that chooses GitLab's projects, beside `projects`. The
 * browser cookie authorizes them.
 *
 * `projects/reload` reads GitLab's list again and answers as `receive` does.
 */
export const connectorReturnProjectsReloadBodySchema = lazySchema(() =>
  z.strictObject({ attemptId: connectorReturnAttemptIdSchema }),
);
/** `projects/search` answers a `gitlabProjectSearchResponseSchema`. */
export const connectorReturnProjectsSearchBodySchema = lazySchema(() =>
  z.strictObject({
    attemptId: connectorReturnAttemptIdSchema,
    search: gitlabProjectSearchTextSchema,
  }),
);
/** `projects/cancel` ends the attempt, in the app too. */
export const connectorReturnProjectsCancelBodySchema =
  connectorReturnProjectsReloadBodySchema;
function projectsCancelAnswerSchema(reader: boolean) {
  const { object, retry } = browserAnswerShapes(reader);
  return object({ kind: z.literal("cancelled"), retry });
}
export const connectorReturnProjectsCancelAnswerSchema = lazySchema(() =>
  projectsCancelAnswerSchema(false),
);
export const connectorReturnProjectsCancelAnswerReaderSchema = lazySchema(() =>
  projectsCancelAnswerSchema(true),
);
export type ConnectorReturnProjectsCancelAnswer = z.infer<
  typeof connectorReturnProjectsCancelAnswerSchema
>;

export const connectorReturnOutcomeBodySchema = lazySchema(() =>
  z.strictObject({ attemptId: connectorReturnAttemptIdSchema }),
);
function outcomeAnswerSchema(reader: boolean) {
  const { object, shown, label, names, retry, adminMessage, refused } =
    browserAnswerShapes(reader);
  return z.discriminatedUnion("kind", [
    object({
      kind: z.enum([
        "waiting",
        "pending",
        "choose",
        "next",
        "linked",
        /** The app has the account list, or the Switch question, open. */
        "github-accounts",
        "github-switch",
        /** Nothing is known of the return any more. It may have connected. */
        "unknown",
      ]),
    }),
    object({
      kind: z.literal("awaiting_approval"),
      /** The GitHub account whose owner is asked. */
      accountLogin: shown(label),
      /** What an owner opens to connect it, for a team. */
      ownerLink: shown(httpsUrl.nullable()),
    }),
    object({ kind: z.literal("cancelled"), retry, adminMessage }),
    object({
      kind: z.literal("connected"),
      workspaceLabel: label,
      linearNamingUrl: linearNamingUrlSchema.optional(),
      botName: names.botName,
    }),
    refused,
  ]);
}
/** `POST /api/connector-returns/outcome`: how the bound browser's attempt stands. */
export const connectorReturnOutcomeAnswerSchema = lazySchema(() =>
  outcomeAnswerSchema(false),
);
export const connectorReturnOutcomeAnswerReaderSchema = lazySchema(() =>
  outcomeAnswerSchema(true),
);
export type ConnectorReturnOutcomeAnswer = z.infer<
  typeof connectorReturnOutcomeAnswerSchema
>;

const destinations = {
  slack: {
    origin: "https://slack.com",
    path: /^\/(?:oauth\/v2|openid\/connect)\/authorize$/,
  },
  discord: { origin: "https://discord.com", path: /^\/oauth2\/authorize$/ },
  linear: { origin: "https://linear.app", path: /^\/oauth\/authorize$/ },
  gitlab: { origin: "https://gitlab.com", path: /^\/oauth\/authorize$/ },
  jira: { origin: "https://auth.atlassian.com", path: /^\/authorize$/ },
  pagerduty: {
    origin: "https://identity.pagerduty.com",
    path: /^\/oauth\/authorize$/,
  },
  teams: {
    origin: "https://login.microsoftonline.com",
    path: /^\/(?:organizations\/(?:oauth2\/v2\.0\/authorize|v2\.0\/adminconsent)|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/(?:v2\.0\/adminconsent|oauth2\/v2\.0\/authorize))$/i,
  },
  sentry: {
    origin: "https://sentry.io",
    path: /^\/(?:sentry-apps\/[a-zA-Z0-9_-]+\/external-install|oauth\/authorize)\/$/,
  },
  github: {
    origin: "https://github.com",
    path: /^\/(?:login\/oauth\/authorize|apps\/[a-zA-Z0-9_-]+\/installations\/new(?:\/permissions)?)$/,
  },
};

// Authn binds the actual tenant, app and discovered MCP endpoint to the
// selection. Both peers check the destination before releasing a launch.
export function matchesConnectorReturnAuthorization(
  provider: ConnectorReturnProvider,
  result: Pick<
    Extract<ConnectorReturnResult, { kind: "authorize" }>,
    "url" | "authorizationEndpoint"
  >,
): boolean {
  if (!httpsUrl.safeParse(result.url).success) return false;
  const url = new URL(result.url);
  if (provider === "mcp") {
    const endpoint = httpsUrl.safeParse(result.authorizationEndpoint);
    if (!endpoint.success) return false;
    const expected = new URL(endpoint.data);
    return expected.origin === url.origin && expected.pathname === url.pathname;
  }
  const destination = destinations[provider];
  return (
    result.authorizationEndpoint === undefined &&
    ((url.origin === destination.origin &&
      destination.path.test(url.pathname)) ||
      (provider === "sentry" && isSentryOrganizationInstall(result.url)))
  );
}
