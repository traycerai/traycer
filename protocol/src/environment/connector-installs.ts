import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const GITHUB_CONNECT_CAPABILITY = "github-connect";
/** This app draws the list of GitHub accounts and the Switch question. */
export const GITHUB_ACCOUNT_LIST_CAPABILITY = "github-account-list";
/** This app opens a Microsoft sign-in that asks for the organization. */
export const TEAMS_SIGN_IN_FIRST_CAPABILITY = "teams-sign-in-first";
/** The app uses connector returns. The dashboard can still offer its token form. */
export const CONNECTOR_RETURN_CAPABILITY = "connector-return";
/** The app starts a Connect again from `<scheme>://connector/retry#<attempt id>`. */
export const CONNECTOR_RETRY_LINK_CAPABILITY = "connector-retry-link";

const connectorActionToolsSchema = lazySchema(() =>
  z.strictObject({
    serverId: z.string().uuid(),
    updatedAt: z.string().datetime(),
  }),
);
export const connectorActionInstallSchema = lazySchema(() =>
  z.strictObject({
    installKey: z.string().uuid(),
    ownershipGeneration: z.string().uuid(),
    credentialRevision: z.number().int().positive(),
  }),
);
/** Identifies the selected records against which an action must be checked. */
export const connectorServiceActionSnapshotSchema = lazySchema(() =>
  z.strictObject({
    tools: connectorActionToolsSchema.nullable(),
    install: connectorActionInstallSchema.nullable(),
  }),
);
export const connectorServiceActionSnapshotReaderSchema = lazySchema(() =>
  connectorServiceActionSnapshotSchema.strip().extend({
    tools: connectorActionToolsSchema.strip().nullable(),
    install: connectorActionInstallSchema.strip().nullable(),
  }),
);
export type ConnectorServiceActionSnapshot = z.infer<
  typeof connectorServiceActionSnapshotSchema
>;
/** The bot a Discord install completes: its waiting row, and its name for the pages. */
export const connectorInstallDiscordBotSchema = lazySchema(() =>
  z.strictObject({
    waitingId: z.uuid(),
    botName: z.string().min(1).max(1_000),
  }),
);
/** Starts are fenced to the records observed in the combined read. */
export const connectorInstallStartBodySchema = lazySchema(() =>
  z.strictObject({
    actionSnapshot: connectorServiceActionSnapshotSchema,
    /** Discord only. Any other service refuses it. */
    discord: connectorInstallDiscordBotSchema.optional(),
  }),
);
export type ConnectorInstallStartBody = z.infer<
  typeof connectorInstallStartBodySchema
>;

const authorizationUrl = lazySchema(() =>
  z
    .string()
    .url({ abort: true })
    .max(8_192)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          url.username.length === 0 &&
          url.password.length === 0 &&
          new TextEncoder().encode(value).byteLength <= 8_192
        );
      } catch {
        return false;
      }
    }),
);

/** POST makes the link a Linear admin opens, DELETE ends the wait for them. */
export const linearAdminLinkBodySchema = connectorInstallStartBodySchema;
export const linearAdminLinkResponseSchema = lazySchema(() =>
  z.strictObject({
    url: z.string().url().max(8_192),
    expiresAt: z.string().datetime({ offset: true }),
  }),
);
export const linearAdminLinkResponseReaderSchema = lazySchema(() =>
  linearAdminLinkResponseSchema.strip(),
);
export type LinearAdminLinkResponse = z.infer<
  typeof linearAdminLinkResponseSchema
>;
export const linearAdminLinkEndResponseSchema = lazySchema(() =>
  z.strictObject({ status: z.literal("ended") }),
);
export const linearAdminLinkEndResponseReaderSchema = lazySchema(() =>
  linearAdminLinkEndResponseSchema.strip(),
);
export const connectorInstallStartResponseSchema = lazySchema(() =>
  z.strictObject({
    url: authorizationUrl,
  }),
);
export const connectorInstallStartResponseReaderSchema = lazySchema(() =>
  connectorInstallStartResponseSchema.strip(),
);
export type ConnectorInstallStartResponse = z.infer<
  typeof connectorInstallStartResponseSchema
>;

function hasOrigin(value: string, origin: string): boolean {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

export const githubUrlSchema = lazySchema(() =>
  authorizationUrl.refine((value) => hasOrigin(value, "https://github.com")),
);
export const githubSelectionVersionSchema = lazySchema(() =>
  z.string().regex(/^[a-f0-9]{64}$/),
);
export const githubNumericIdSchema = lazySchema(() =>
  z
    .string()
    .refine(
      (value) =>
        /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)),
    ),
);
/** Users of an enterprise have an underscore in their login. */
const githubTripLogin = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/),
);
/**
 * What the browser is sent to GitHub for.
 * - `connect`: approve Traycer, then the account list, or straight on to the
 *   install page when no account has Traycer yet. With a `linkId` it is for
 *   that account, as when signing in again: once the account is connected the
 *   attempt ends as `connected` with it, and otherwise on the list.
 * - `install`: the install page, on the account named here if there is one.
 * - `switch`: GitHub asks which user.
 * - `look`: the settings of the account named here, for a person with several
 *   GitHub users. The browser stays on GitHub, and the attempt ends as
 *   `cancelled` once it is sent there.
 */
export const githubConnectTripSchema = lazySchema(() =>
  z
    .strictObject({
      trip: z.enum(["connect", "install", "switch", "look"]),
      /** GitHub's own id of the account. */
      accountId: githubNumericIdSchema.optional(),
      accountLogin: githubTripLogin.optional(),
      /** The account's line in the list, for one that has a line. */
      linkId: z.string().uuid().optional(),
    })
    .refine(
      ({ trip, accountId, accountLogin, linkId }) =>
        trip !== "look" ||
        accountId !== undefined ||
        accountLogin !== undefined ||
        linkId !== undefined,
    ),
);
export type GithubConnectTrip = z.infer<typeof githubConnectTripSchema>;
const githubInstallKey = lazySchema(() =>
  z.string().regex(/^github:[a-f0-9]{64}$/),
);
const githubSnapshotSchema = lazySchema(() =>
  z.strictObject({ tools: z.null(), install: z.null() }),
);
const githubDashboardStart = lazySchema(() =>
  z.strictObject({
    origin: z.literal("dashboard"),
    selectionVersion: githubSelectionVersionSchema,
  }),
);
export const githubConnectorInstallStartBodySchema = lazySchema(() =>
  githubDashboardStart
    .extend({
      actionSnapshot: githubSnapshotSchema,
      /** Connects this link's account or refuses. Without it, any account. */
      linkId: z.string().uuid().optional(),
      github: githubConnectTripSchema.optional(),
    })
    .refine(
      ({ linkId, github }) => linkId === undefined || github === undefined,
    ),
);
export const githubPersonLinkStartBodySchema = githubDashboardStart;
export const githubConnectorInstallStartResponseSchema = lazySchema(() =>
  z.strictObject({ url: githubUrlSchema }),
);
export const githubPersonUnlinkBodySchema = lazySchema(() =>
  z.strictObject({ selectionVersion: githubSelectionVersionSchema }),
);
export const githubPersonUnlinkResponseSchema = lazySchema(() =>
  z.strictObject({ status: z.literal("unlinked") }),
);
export const githubPersonUnlinkResponseReaderSchema = lazySchema(() =>
  githubPersonUnlinkResponseSchema.strip(),
);
const githubUnlinkEnvironmentsReaderSchema = lazySchema(() =>
  z.object({
    names: z.array(z.string().min(1)),
    count: z.number().int().nonnegative(),
  }),
);
/** `GET /api/v3/user/github/link`: null while the person has no usable link. */
export const githubPersonLinkResponseReaderSchema = lazySchema(() =>
  z.object({
    link: z
      .object({
        login: z.string().min(1).nullable(),
        version: githubSelectionVersionSchema,
        /** Where bots and sandboxes lose GitHub with it. Older servers don't
         * send it. */
        environments: githubUnlinkEnvironmentsReaderSchema
          .optional()
          .catch(undefined),
      })
      .nullable(),
  }),
);
export type GithubPersonLink = NonNullable<
  z.infer<typeof githubPersonLinkResponseReaderSchema>["link"]
>;
/** `DELETE /api/v3/user/github/link`: false when there was no link to end. */
export const githubPersonLinkDeleteResponseReaderSchema = lazySchema(() =>
  z.object({ unlinked: z.boolean() }),
);

export const slackConnectorInstallStartResponseSchema = lazySchema(() =>
  z.strictObject({
    url: authorizationUrl.refine((value) =>
      hasOrigin(value, "https://slack.com"),
    ),
  }),
);
export const slackConnectorInstallStartResponseReaderSchema = lazySchema(() =>
  slackConnectorInstallStartResponseSchema.strip(),
);
export const slackPersonLinkStartBodySchema = lazySchema(() =>
  z.strictObject({}),
);
export type SlackPersonLinkStartBody = z.infer<
  typeof slackPersonLinkStartBodySchema
>;
export const slackPersonLinkStartResponseSchema =
  slackConnectorInstallStartResponseSchema;
export const slackPersonLinkStartResponseReaderSchema =
  slackConnectorInstallStartResponseReaderSchema;
export type SlackPersonLinkStartResponse = z.infer<
  typeof slackPersonLinkStartResponseSchema
>;
/**
 * Whether an address installs a Sentry app in one organization: that
 * organization's own host, `<slug>.sentry.io`, and only its install page. authn
 * gives it to its own launch page, to the return page and to a dashboard that
 * asks with `?organizations=1`. An app gets the address on `https://sentry.io`,
 * the only one an older app accepts.
 */
export function isSentryOrganizationInstall(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sentry\.io$/.test(url.host) &&
      /^\/sentry-apps\/[a-zA-Z0-9_-]+\/external-install\/$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}
const sentryAuthorizationRequiredSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("authorization_required"),
    url: authorizationUrl.refine(
      (value) =>
        hasOrigin(value, "https://sentry.io") ||
        isSentryOrganizationInstall(value),
    ),
  }),
);
const sentryAlreadyConnectedSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("connected"),
  }),
);
export const sentryConnectorInstallStartResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sentryAuthorizationRequiredSchema,
    sentryAlreadyConnectedSchema,
  ]),
);
export const sentryConnectorInstallStartResponseReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sentryAuthorizationRequiredSchema.strip(),
    sentryAlreadyConnectedSchema.strip(),
  ]),
);
export type SentryConnectorInstallStartResponse = z.infer<
  typeof sentryConnectorInstallStartResponseSchema
>;

const installState = lazySchema(() => z.string().regex(/^[A-Za-z0-9_-]{43}$/));
export const slackConnectorInstallCallbackBodySchema = lazySchema(() =>
  z.strictObject({
    state: installState,
    code: z.string().min(1).max(4_096),
  }),
);
export type SlackConnectorInstallCallbackBody = z.infer<
  typeof slackConnectorInstallCallbackBodySchema
>;
export const slackPersonLinkCallbackBodySchema =
  slackConnectorInstallCallbackBodySchema;
export type SlackPersonLinkCallbackBody = z.infer<
  typeof slackPersonLinkCallbackBodySchema
>;
export const sentryConnectorInstallCallbackBodySchema = lazySchema(() =>
  z.strictObject({
    state: installState,
    code: z.string().regex(/^[A-Za-z0-9]{8,256}$/),
    installationId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
    orgSlug: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  }),
);
export type SentryConnectorInstallCallbackBody = z.infer<
  typeof sentryConnectorInstallCallbackBodySchema
>;

const personalTarget = lazySchema(() =>
  z.strictObject({ kind: z.literal("personal") }),
);
const teamTarget = lazySchema(() =>
  z.strictObject({
    kind: z.literal("team"),
    teamSlug: z.string().min(1).max(255),
  }),
);
export const connectorInstallCallbackTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [personalTarget, teamTarget]),
);
export const slackPersonLinkCallbackResponseSchema = lazySchema(() =>
  z.strictObject({
    target: connectorInstallCallbackTargetSchema,
  }),
);
export const slackPersonLinkCallbackResponseReaderSchema = lazySchema(() =>
  slackPersonLinkCallbackResponseSchema.strip().extend({
    target: z.discriminatedUnion("kind", [
      personalTarget.strip(),
      teamTarget.strip(),
    ]),
  }),
);
export type SlackPersonLinkCallbackResponse = z.infer<
  typeof slackPersonLinkCallbackResponseSchema
>;
/** Which server `installKey` is, and the bot it was started for, if one was. */
const callbackDiscordSchema = lazySchema(() =>
  z.strictObject({
    serverId: z.string().regex(/^[1-9]\d{0,19}$/),
    serverName: z.string().min(1).max(100),
    waitingId: z.uuid().nullable(),
    botName: z.string().min(1).max(1_000).nullable(),
  }),
);
export const connectorInstallCallbackResponseSchema = lazySchema(() =>
  z.strictObject({
    installKey: z.string().min(1).max(255),
    credentialRevision: z.number().int().positive(),
    target: connectorInstallCallbackTargetSchema,
    discord: callbackDiscordSchema.optional(),
  }),
);
export const connectorInstallCallbackResponseReaderSchema = lazySchema(() =>
  connectorInstallCallbackResponseSchema.strip().extend({
    discord: callbackDiscordSchema.strip().optional(),
    target: z.discriminatedUnion("kind", [
      personalTarget.strip(),
      teamTarget.strip(),
    ]),
  }),
);
export type ConnectorInstallCallbackResponse = z.infer<
  typeof connectorInstallCallbackResponseSchema
>;

export const connectorServiceDisconnectBodySchema = lazySchema(() =>
  z.strictObject({
    actionSnapshot: connectorServiceActionSnapshotSchema,
  }),
);
export type ConnectorServiceDisconnectBody = z.infer<
  typeof connectorServiceDisconnectBodySchema
>;
const sentryUninstallUrl = lazySchema(() =>
  z
    .string()
    .regex(
      /^https:\/\/sentry\.io\/settings\/[a-z0-9][a-z0-9_-]{0,49}\/sentry-apps\/[a-z0-9][a-z0-9_-]{0,63}\/$/,
    ),
);
export const connectorServiceDisconnectResponseSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("disconnected"),
    sentryUninstallUrl: sentryUninstallUrl.optional(),
  }),
);
export const connectorServiceDisconnectResponseReaderSchema = lazySchema(() =>
  connectorServiceDisconnectResponseSchema
    .strip()
    .extend({
      sentryUninstallUrl: sentryUninstallUrl.optional().catch(undefined),
    })
    .transform(({ status, sentryUninstallUrl }) =>
      sentryUninstallUrl === undefined
        ? { status }
        : { status, sentryUninstallUrl },
    ),
);
export type ConnectorServiceDisconnectResponse = z.infer<
  typeof connectorServiceDisconnectResponseSchema
>;

export const githubConnectorDisconnectBodySchema = lazySchema(() =>
  z.strictObject({
    ownershipGeneration: z.string().uuid(),
    revision: z.number().int().positive(),
  }),
);
export const githubConnectorDisconnectResponseSchema = lazySchema(() =>
  z.strictObject({ status: z.literal("disconnected") }),
);
export const githubConnectorDisconnectResponseReaderSchema = lazySchema(() =>
  githubConnectorDisconnectResponseSchema.strip(),
);

export const connectorInstallStatusSchema = lazySchema(() =>
  z.enum(["connected", "awaiting_approval", "disconnected"]),
);

/** `statusReason` of a Linear row: with `awaiting_approval`. */
export const LINEAR_ADMIN_NEEDED = "linear_admin_needed";
/** With `disconnected`, in Personal: the person's own approval ended at Linear. */
export const LINEAR_PERSON_ENDED = "linear_person_ended";
/** With `connected`: the app reaches no Linear team yet. */
export const LINEAR_NO_TEAMS = "linear_no_teams";

/** Credential-free environment install, separate from the MCP server list. */
export const connectorInstallSummarySchema = lazySchema(() =>
  z.strictObject({
    id: z.string().min(1),
    environmentId: z.string().min(1),
    provider: z.string().min(1),
    vendorAccountId: z.string().nullable(),
    vendorAccountLabel: z.string().nullable(),
    botAddress: z.string().min(1).nullable(),
    status: connectorInstallStatusSchema,
    statusReason: z.string().nullable(),
    /** The service ended the sign-in while `status` stays connected: what is
     * already set up works on, and a change needs a Reconnect. */
    access: z.literal("ended").optional(),
  }),
);
export type ConnectorInstallSummary = z.infer<
  typeof connectorInstallSummarySchema
>;

/** A later server's `access` must not cost a reader the whole list. */
const connectorInstallSummaryReaderSchema = lazySchema(() =>
  connectorInstallSummarySchema.strip().extend({
    access: z.literal("ended").optional().catch(undefined),
  }),
);

/** Server serializers reject unknown fields; readers project only the known fields. */
export const connectorInstallListResponseSchema = lazySchema(() =>
  z.strictObject({
    installs: z.array(connectorInstallSummarySchema),
  }),
);
export const connectorInstallListResponseReaderSchema = lazySchema(() =>
  connectorInstallListResponseSchema.strip().extend({
    installs: z.array(connectorInstallSummaryReaderSchema),
  }),
);
export type ConnectorInstallListResponse = z.infer<
  typeof connectorInstallListResponseSchema
>;

/** Only providers the server can install in this environment are advertised. */
const connectorInstallProviderSchema = lazySchema(() =>
  z.strictObject({
    id: z.string().min(1),
  }),
);
export const connectorInstallProvidersResponseSchema = lazySchema(() =>
  z.strictObject({
    providers: z.array(connectorInstallProviderSchema),
  }),
);
export const connectorInstallProvidersResponseReaderSchema = lazySchema(() =>
  connectorInstallProvidersResponseSchema.strip().extend({
    providers: z.array(connectorInstallProviderSchema.strip()),
  }),
);
export type ConnectorInstallProvidersResponse = z.infer<
  typeof connectorInstallProvidersResponseSchema
>;

const connectedToolsSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("connected"),
    serverId: z.string().uuid(),
  }),
);
const disconnectedToolsSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("disconnected"),
    serverId: z.string().uuid().nullable(),
  }),
);
const toolsSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    connectedToolsSchema,
    disconnectedToolsSchema,
  ]),
);
const toolsReaderSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    connectedToolsSchema.strip(),
    disconnectedToolsSchema.strip(),
  ]),
);
/**
 * `status` "disconnected" with this reason is a connection the service ended.
 * Without a reason, a person disconnected it.
 */
export const CONNECTOR_ACCESS_ENDED = "access_ended";

/** A Sentry row that waits for an admin of the organization. */
export const SENTRY_WAITING_REASONS = [
  "sentry_admin_requested",
  "sentry_admin_link_ended",
  "sentry_admin_approved",
] as const;
export type SentryWaitingReason = (typeof SENTRY_WAITING_REASONS)[number];

/** Reads go on. Only the sign-in that gives bots their names has ended. */
export const SENTRY_APPROVAL_ENDED = "sentry_approval_ended";

/** Absent for any other row, and for a reason this build doesn't know. */
export function sentryWaitingReason(install: {
  readonly provider: string;
  readonly status: string;
  readonly statusReason: string | null;
}): SentryWaitingReason | undefined {
  if (install.provider !== "sentry" || install.status !== "awaiting_approval")
    return undefined;
  return SENTRY_WAITING_REASONS.find((value) => value === install.statusReason);
}

/**
 * The request a service's own admin has to approve. Only for a person who may
 * change connectors: whoever holds the link can read who asks.
 */
export const connectorApprovalSchema = lazySchema(() =>
  z.strictObject({
    /** What the admin opens. Null once the link has ended or was approved. */
    url: authorizationUrl.nullable(),
    /** When the link ends, or ended. Null once it was approved. */
    endsAt: z.string().datetime().nullable(),
    /** Whether the person who reads this started the request. */
    yours: z.boolean(),
  }),
);
export type ConnectorApproval = z.infer<typeof connectorApprovalSchema>;

const environmentInstallSchema = lazySchema(() =>
  connectorInstallSummarySchema.extend({
    botAddress: z.null(),
    approval: connectorApprovalSchema.optional(),
    /**
     * PagerDuty: whether the connection may add notes to incidents. Absent
     * where the server doesn't say.
     */
    addsNotes: z.boolean().optional(),
  }),
);
// The row must outlive an approval this build can't read.
const environmentInstallReaderSchema = lazySchema(() =>
  connectorInstallSummaryReaderSchema.extend({
    botAddress: z.null(),
    approval: connectorApprovalSchema.strip().optional().catch(undefined),
    addsNotes: z.boolean().optional().catch(undefined),
  }),
);

/**
 * `POST /api/v3/environments/:id/connector-installs/sentry/request/renew`: a
 * new link for the same organization. The one before it ends.
 */
export const sentryRequestRenewBodySchema = lazySchema(() =>
  z.strictObject({}),
);
export const sentryRequestRenewResponseSchema = lazySchema(() =>
  z.strictObject({ approval: connectorApprovalSchema }),
);
export const sentryRequestRenewResponseReaderSchema = lazySchema(() =>
  z.object({ approval: connectorApprovalSchema.strip() }),
);

const eventsBaseSchema = lazySchema(() =>
  z.strictObject({
    status: connectorInstallStatusSchema,
    installs: z.array(environmentInstallSchema).max(1),
  }),
);
function hasConsistentEvents(events: {
  readonly status: z.infer<typeof connectorInstallStatusSchema>;
  readonly installs: readonly {
    readonly status: z.infer<typeof connectorInstallStatusSchema>;
  }[];
}): boolean {
  const install = events.installs[0];
  return install === undefined
    ? events.status === "disconnected"
    : events.status === install.status;
}
const managedEventsSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("managed_elsewhere"),
    status: z.enum(["connected", "disconnected"]),
    installs: z.array(environmentInstallSchema).length(0),
  }),
);
const eventsSchema = lazySchema(() =>
  z.union([managedEventsSchema, eventsBaseSchema.refine(hasConsistentEvents)]),
);
const regularEventsReaderSchema = lazySchema(() =>
  eventsBaseSchema
    .strip()
    .extend({
      kind: z.never().optional(),
      installs: z.array(environmentInstallReaderSchema).max(1),
    })
    .refine(hasConsistentEvents),
);
const eventsReaderSchema = lazySchema(() =>
  z.union([
    managedEventsSchema.strip().extend({
      installs: z.array(environmentInstallReaderSchema).length(0),
    }),
    regularEventsReaderSchema,
  ]),
);
const teamsAddUrl = lazySchema(() =>
  authorizationUrl.refine((value) =>
    hasOrigin(value, "https://teams.microsoft.com"),
  ),
);
const linearAdminWaitSchema = lazySchema(() =>
  z.strictObject({
    expiresAt: z.string().datetime({ offset: true }),
    /** Whether the person who reads the row asked for it. */
    mine: z.boolean(),
  }),
);
const linearRowSchema = lazySchema(() =>
  z.strictObject({
    workspaceUrlKey: z.string().min(1).nullable(),
    /** A link for a Linear admin is out and not used yet. */
    adminWait: linearAdminWaitSchema.nullable(),
  }),
);
const jiraBots = lazySchema(() =>
  z.strictObject({
    /** Connected ones only, not one that waits for Install. */
    count: z.number().int().nonnegative(),
    /** The Jira sites they are in, each once. */
    siteUrls: z
      .array(
        z.url({ protocol: /^https$/, hostname: /^[a-z0-9.-]+$/ }).max(2048),
      )
      .max(1_000),
  }),
);
const connectorBaseSchema = lazySchema(() =>
  z.strictObject({
    catalogueId: z.string().min(1),
    tools: toolsSchema.nullable(),
    events: eventsSchema.nullable(),
    actionSnapshot: connectorServiceActionSnapshotSchema,
    /** The signed-out tools server is omitted from the member's server list. */
    toolsServerHidden: z.literal(true).optional(),
    /** Opens Microsoft Teams on adding the app to a team. Teams row only. */
    teamsAddUrl: teamsAddUrl.optional(),
    /** Linear row only. */
    linear: linearRowSchema.optional(),
    /**
     * Bots in Jira under their own names. Absent while this deployment can't
     * put bots there. Atlassian row only.
     */
    jiraBots: jiraBots.optional(),
  }),
);
function hasConsistentConnector(connector: {
  readonly toolsServerHidden?: true | undefined;
  readonly catalogueId: string;
  readonly tools: { readonly serverId: string | null } | null;
  readonly events: {
    readonly status: string;
    readonly kind?: string | undefined;
    readonly installs: readonly { readonly id: string }[];
  } | null;
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
}): boolean {
  const events = connector.events;
  const selectedInstall = events?.installs[0];
  return (
    (connector.tools !== null || events !== null) &&
    (events?.kind !== "managed_elsewhere" ||
      connector.catalogueId === "github") &&
    (connector.catalogueId !== "github" ||
      connector.actionSnapshot.install === null) &&
    (!connector.toolsServerHidden ||
      (connector.tools === null && connector.actionSnapshot.tools !== null)) &&
    // A hidden tools part may retain its snapshot for fenced disconnects.
    (connector.tools === null ||
      connector.tools.serverId ===
        (connector.actionSnapshot.tools?.serverId ?? null)) &&
    (events === null ||
      (selectedInstall === undefined
        ? connector.actionSnapshot.install === null
        : selectedInstall.id === connector.actionSnapshot.install?.installKey))
  );
}

/** The reasons known here. Keep the wire open to newer ones. */
export const GITHUB_ACCOUNT_STATUS_REASONS = [
  "github_install_requested",
  "github_install_approved",
  "github_installation_suspended",
  "github_unavailable",
  "github_reproving",
] as const;
export type GithubAccountStatusReason =
  (typeof GITHUB_ACCOUNT_STATUS_REASONS)[number];

/** Why an account needs somebody. A healthy account has none. */
export const githubAccountReasonSchema = lazySchema(() =>
  z.enum([
    /** An owner of the account suspended Traycer, and can lift it. */
    "suspended",
    /** Traycer suspended itself there. Nobody can lift it on GitHub. */
    "suspended_by_traycer",
    "removed",
    /**
     * The sign-in of whoever connected it, who may not be the viewer. Also on
     * the viewer's own approved request that only waits for their sign-in.
     */
    "sign_in_ended",
    /** The viewer ended their own sign-in here. */
    "unlinked",
    /** Whoever connected it left the team. `personName` says who. */
    "person_left",
    /** The account works. Traycer asks for more than it was given. */
    "new_permissions",
    "declined",
    "installed_not_connected",
    /** Approved on GitHub, and an owner has to connect it here. */
    "owner_can_finish",
  ]),
);
export type GithubAccountReason = z.infer<typeof githubAccountReasonSchema>;

/** What an account's line says beyond its status. */
function githubAccountDetailShape(reader: boolean) {
  function shown<T extends z.ZodType>(schema: T) {
    return reader ? schema.optional().catch(undefined) : schema.optional();
  }
  return {
    reason: shown(githubAccountReasonSchema),
    /** Only with `person_left`. */
    personName: shown(z.string().min(1)),
    /** The viewer's other environments on the same installation, by name. */
    alsoIn: shown(z.array(z.string().min(1))),
    /** How many repositories the viewer reaches, when that is fewer. */
    viewerRepositoryCount: shown(z.number().int().nonnegative()),
    /** What an owner opens to connect it, for a team's request. */
    ownerLink: shown(authorizationUrl),
    /**
     * Only when the viewer's own GitHub sign-in reaches the installation: they
     * may read its repository names and connect it without a browser.
     */
    installationId: shown(githubNumericIdSchema),
  };
}
export const githubAccountDetailSchema = lazySchema(() =>
  z.strictObject(githubAccountDetailShape(false)),
);

export const githubConnectorAccountSchema = lazySchema(() =>
  githubConnectorDisconnectBodySchema.extend({
    linkId: z.string().uuid(),
    installKey: githubInstallKey.nullable(),
    accountLogin: z.string().min(1).nullable(),
    accountType: z.string().min(1).nullable(),
    viewerCanFinish: z.boolean().optional(),
    status: connectorInstallStatusSchema,
    statusReason: z.string().nullable(),
    repositorySelection: z.enum(["all", "selected"]).nullable(),
    repositoryCount: z.number().int().nonnegative().nullable(),
    manageUrl: githubUrlSchema.nullable(),
    toolsServerId: z.string().uuid().nullable(),
    ...githubAccountDetailSchema.shape,
  }),
);
export type GithubConnectorAccount = z.infer<
  typeof githubConnectorAccountSchema
>;

const THIS_ACCOUNT = "this account";

function andMore(count: number): string {
  return `and ${count} more`;
}

function environmentNames(names: readonly string[]): string {
  const list = names.slice(0, 2).join(", ");
  return names.length > 2 ? `${list} ${andMore(names.length - 2)}` : list;
}

export const GITHUB_ACCOUNT_COPY = {
  connect: "Connect",
  reconnect: "Reconnect",
  disconnect: "Disconnect",
  connected: "Connected",
  account: "GitHub account",
  add: "Connect another account",
  all: "All repositories",
  count: (n: number) => (n === 1 ? "1 repository" : `${n} repositories`),
  manage: "Manage repositories",
  waiting: "Waiting for GitHub",
  requested: "Waiting for a GitHub owner",
  disconnected: "Not connected",
  unavailable: "Couldn't load GitHub accounts. Try again.",
  choose: "Choose a GitHub account",
  confirmUnlink: "Unlink",
  tools: (login: string) => `Tools for ${login}`,
  reserved: "Connect GitHub in Connectors.",
  cancel: (login: string) => `Cancel request for ${login}`,

  addAccount: "Add account",
  anotherAccount: "Use another account",
  chooseAccount: "Choose an account",
  signIn: "Sign in",
  signInEnded: "Your GitHub sign-in ended",
  cancelled: "Cancelled on GitHub",
  expired: "GitHub request expired",
  wrongCode:
    "This code doesn’t match this connection. Check the code in your browser.",
  connecting: "Connecting",
  disconnecting: "Disconnecting",
  tryAgain: "Try again",
  done: "Done",

  newPermissions: "New permissions to approve",
  review: "Review on GitHub",
  suspended: "Suspended on GitHub",
  unsuspend: "Unsuspend on GitHub",
  removed: "Removed on GitHub",
  noAnswer: "GitHub didn’t answer",
  declined: "Not approved on GitHub",
  askAgain: "Ask again",
  stopWaiting: "Stop waiting",
  approvedOnGithub: "Approved on GitHub",
  ownerCanFinish: (account: string | null) =>
    `An owner of ${account ?? "this GitHub account"} can finish connecting`,
  installedNotConnected: "Installed on GitHub, not connected",
  personLeft: (person: string, environment: string) =>
    `${person} left ${environment}`,

  changeRepositories: "Change repositories",
  alsoChanges: (environments: readonly string[]) =>
    `Also changes ${environmentNames(environments)}`,
  repositoriesOf: (login: string) => `${login} repositories`,
  andMore,

  agents: "Agents",
  agentsFor: (login: string) => `Agents that can use ${login}`,
  allAgents: "All agents",
  chooseAgents: "Choose agents",
  forAllAgents: "Use for all agents",

  disconnectFrom: (environment: string) => `Disconnect from ${environment}`,
  disconnectTitle: (login: string, environment: string) =>
    `Disconnect ${login} from ${environment}?`,
  disconnectCost: (login: string) =>
    `Bots and sandboxes stop working with ${login} on GitHub.`,

  signedInAs: (login: string) => `Signed in as ${login}`,
  switchUser: "Switch user",
  switchTitle: (login: string) => `Switch GitHub user to ${login}?`,
  switchConfirm: "Switch",
  keepUser: (login: string) => `Keep ${login}`,
  unlinkUser: (login: string) => `Unlink ${login}`,
  unlinkUserTitle: (login: string) => `Unlink ${login}?`,
  youLose: "You lose",
  loseRequest: (account: string) => `Request for ${account}`,
  loseRepositories: (lost: number, total: number, account: string) =>
    `${lost} of ${total} ${account} repositories`,
  loseRecognition: (login: string) => `Bots recognizing ${login} on GitHub`,

  yourAccount: "Your account",
  organization: "Organization",
  alsoIn: (environments: readonly string[]) =>
    `Also in ${environmentNames(environments)}`,
  checkOnGithub: "Check on GitHub",
  differentAccount: "Install on another account",
  accountStaysConnected: (login: string) => `${login} stays connected.`,
  accountsStayConnected: "Your connected accounts stay connected.",
  ownerOnly: "Only an owner can connect it",
  loadingAccounts: "Loading accounts",
  accountsFailed: "Couldn’t load GitHub accounts",

  /** The names of buttons that read the same beside every account. */
  named: {
    check: (login: string) => `Check ${login} on GitHub`,
    connect: (login: string) => `Connect ${login}`,
    reconnect: (login: string) => `Reconnect ${login}`,
    tryAgain: (login: string) => `Try again with ${login}`,
    copyMessage: (login: string) => `Copy message for an owner of ${login}`,
  },

  /** The notification when a request to an owner ends, and its second line. */
  notifyConnected: (account: string) => `${account} is connected`,
  notifyApproved: (account: string) => `${account} was approved`,
  notifyDeclined: (account: string) => `${account} wasn’t approved`,
  notifyPlace: (environment: string) => `GitHub · ${environment}`,

  /** The chat's card for a repository the bot can't reach. */
  cardTitle: (repository: string, account: string) =>
    `Add ${repository} to ${account}`,
  cardPlace: "GitHub",
  cardDone: "Added",
} as const;

export const GITHUB_UNLINK_COST =
  "Unlinks it in every environment. Bots and sandboxes lose access through it.";

/**
 * What the Unlink question says it ends: the environments the server names, and
 * how many more there are. Without any it stays general.
 */
export function githubUnlinkCost(
  environments:
    | { readonly names: readonly string[]; readonly count: number }
    | undefined,
): string {
  if (!environments?.count) return GITHUB_UNLINK_COST;
  const { names, count } = environments;
  const places = [...names];
  const unnamed = count - names.length;
  if (unnamed > 0)
    places.push(
      `${unnamed}${names.length ? " more" : ""} environment${unnamed === 1 ? "" : "s"}`,
    );
  const last = places.pop();
  const list = places.length ? `${places.join(", ")} and ${last}` : last;
  return `Bots and sandboxes in ${list} lose access through it.`;
}

export const GITHUB_CONNECT_COPY = {
  failed: "Couldn't connect",
  browserFailed: "Couldn't open your browser. Try again.",
  changed: "The GitHub connection changed. Try again.",
  update: "Update Traycer to connect GitHub.",
  cancelled: "Cancelled on GitHub. Nothing changed.",
  expired: "This request expired. Connect again.",
  awaiting_approval: GITHUB_ACCOUNT_COPY.requested,
  mismatch: (login: string) =>
    `You're signed in to GitHub as a different user. Sign in as ${login} and press Connect again.`,
  ownerRequired: (account: string | undefined) =>
    `Only an owner of ${account ?? THIS_ACCOUNT} on GitHub can connect it here.`,
  disconnectFailed: "Couldn't disconnect. Try again.",
  unlinkFailed: "Couldn't unlink. Try again.",
} as const;

export const GITHUB_SANDBOX_COPY = {
  repositories: (login: string, repos: readonly string[]) =>
    `GitHub: ${login}: ${repos.join(", ")}`,
  unknown: "Couldn't check GitHub access.",
  no_grant: "No GitHub grant on this sandbox",
  empty: "No GitHub repositories are available.",
  partial: (account: string) => `${account} · Repository list unavailable`,
  none: (account: string) => `${account} · No repositories`,
} as const;

/** Why an account that is connected here can be off for now. */
const CONNECTED_BUT_OFF: ReadonlySet<string | null> =
  new Set<GithubAccountStatusReason>([
    "github_installation_suspended",
    "github_unavailable",
    "github_reproving",
  ]);

/**
 * Whether GitHub stands with the connected services: by an account that is
 * connected or off. A request alone doesn't hold it.
 */
export function githubStandsConnected(
  accounts: readonly Pick<GithubConnectorAccount, "status" | "statusReason">[],
): boolean {
  return accounts.some(
    ({ status, statusReason }) =>
      status === "connected" ||
      (status === "disconnected" && CONNECTED_BUT_OFF.has(statusReason)),
  );
}

/**
 * Whether the account's request goes on. Its owner answers on GitHub, so while
 * one does, the accounts are read again every `GITHUB_REQUEST_REREAD_MS`.
 */
export function githubRequestGoesOn({
  status,
  reason,
}: Pick<GithubConnectorAccount, "status" | "reason">): boolean {
  return (
    status === "awaiting_approval" &&
    reason !== "declined" &&
    reason !== "installed_not_connected"
  );
}

export const GITHUB_REQUEST_REREAD_MS = 60_000;

/** Why a press on an account's own line connected nothing. */
export type GithubAccountRefusalCode =
  | "github_linked_not_owner"
  | "github_linked_other_account"
  | "github_linked_no_access"
  | "github_no_access";

/**
 * `linkedLogin` is the person's linked GitHub account, `signedInLogin` the one
 * their browser used, and `accountLogin` the one they wanted to connect.
 */
export type GithubRefusalLogin =
  | "linkedLogin"
  | "signedInLogin"
  | "accountLogin";
export type GithubRefusalLogins = {
  readonly [name in GithubRefusalLogin]?: string | undefined;
};

/** The names a refusal may carry. Its code alone is always valid. */
export function githubRefusalNames(
  code: string,
): readonly GithubRefusalLogin[] {
  switch (code) {
    case "github_identity_mismatch":
      return ["linkedLogin"];
    case "github_owner_required":
      return ["accountLogin"];
    case "github_linked_not_owner":
    case "github_linked_other_account":
    case "github_linked_no_access":
      return ["linkedLogin", "accountLogin"];
    case "github_no_access":
      return ["signedInLogin", "accountLogin"];
    default:
      return [];
  }
}

/** Whether every login the refusal carries is one its code may name. */
export function validGithubRefusal(
  code: string,
  { linkedLogin, signedInLogin, accountLogin }: GithubRefusalLogins,
): boolean {
  const names = githubRefusalNames(code);
  return (
    (linkedLogin === undefined || names.includes("linkedLogin")) &&
    (signedInLogin === undefined || names.includes("signedInLogin")) &&
    (accountLogin === undefined || names.includes("accountLogin"))
  );
}

/**
 * The line for a refused press on an account's own line, null for another
 * refusal and without the account's name. Only the first answer names the
 * accounts, so a caller fills `accountLogin` in from the pressed line.
 */
export function githubAccountRefusalLine(
  code: string,
  { linkedLogin, signedInLogin, accountLogin }: GithubRefusalLogins,
): string | null {
  if (!accountLogin) return null;
  const linked = linkedLogin
    ? `Your linked GitHub account, @${linkedLogin},`
    : "Your linked GitHub account";
  const change = "change your linked account in Account settings.";
  switch (code) {
    case "github_linked_not_owner":
      return `${linked} doesn't own ${accountLogin}. An owner can reconnect it, or you can ${change}`;
    case "github_linked_other_account":
      return `${linked} isn't @${accountLogin}. @${accountLogin} can reconnect it, or you can ${change}`;
    case "github_linked_no_access":
      return `${linked} has no access to ${accountLogin}. Get access on GitHub, or ${change}`;
    case "github_no_access":
      return `${signedInLogin ? `@${signedInLogin}` : "This GitHub account"} has no access to ${accountLogin}. Get access on GitHub, then press Reconnect again.`;
    default:
      return null;
  }
}

export const githubCommittedLinkSchema = lazySchema(() =>
  githubConnectorDisconnectBodySchema.extend({
    linkId: z.string().uuid(),
    installKey: githubInstallKey,
  }),
);

/**
 * The viewer's own GitHub user in this environment. `known`: there is none
 * here, and `login` is the one that works in another environment of theirs, so
 * the account list opens without a browser. Only `linked` and `ended` can be
 * switched or unlinked here.
 */
export const githubSignInSchema = lazySchema(() =>
  z.strictObject({
    status: z.enum(["none", "known", "linked", "ended"]),
    login: z.string().min(1).nullable(),
    version: githubSelectionVersionSchema,
    /** The person has used two GitHub users in Traycer. */
    severalUsers: z.boolean(),
  }),
);
export type GithubSignIn = z.infer<typeof githubSignInSchema>;

const githubAccountsSchema = lazySchema(() =>
  z.strictObject({
    selectionVersion: githubSelectionVersionSchema,
    personLinked: z.boolean(),
    viewerLogin: z.string().min(1).optional(),
    /** A start may name the account to connect. Older servers refuse one. */
    connectsAccount: z.literal(true).optional(),
    signIn: githubSignInSchema.optional(),
    accounts: z.array(githubConnectorAccountSchema),
  }),
);
const githubEventsSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("github_accounts"),
    status: connectorInstallStatusSchema,
    installs: z.array(environmentInstallSchema).length(0),
  }),
);
const githubSummarySchema = lazySchema(() =>
  z.strictObject({
    catalogueId: z.literal("github"),
    tools: z.null(),
    events: githubEventsSchema,
    actionSnapshot: githubSnapshotSchema,
    github: githubAccountsSchema,
  }),
);
export type GithubConnectorSummary = z.infer<typeof githubSummarySchema>;
function hasConsistentGithubStatus(row: GithubConnectorSummary): boolean {
  const accounts = row.github.accounts;
  const status = accounts.some((account) => account.status === "connected")
    ? "connected"
    : accounts.some((account) => account.status === "awaiting_approval")
      ? "awaiting_approval"
      : "disconnected";
  return row.events.status === status;
}

/** Credential-free combined status; existing MCP server reads remain unchanged. */
export const environmentConnectorSummarySchema = lazySchema(() =>
  z.union([
    connectorBaseSchema.refine(hasConsistentConnector),
    githubSummarySchema.refine(hasConsistentGithubStatus),
  ]),
);
const environmentConnectorSummaryReaderSchema = lazySchema(() =>
  z.union([
    connectorBaseSchema
      .strip()
      .extend({
        tools: toolsReaderSchema.nullable(),
        events: eventsReaderSchema.nullable(),
        actionSnapshot: connectorServiceActionSnapshotReaderSchema,
        teamsAddUrl: teamsAddUrl.optional().catch(undefined),
        linear: linearRowSchema
          .strip()
          .extend({ adminWait: linearAdminWaitSchema.strip().nullable() })
          .optional()
          .catch(undefined),
        jiraBots: jiraBots.strip().optional().catch(undefined),
      })
      .refine(hasConsistentConnector),
    githubSummarySchema
      .strip()
      .extend({
        events: githubEventsSchema.strip(),
        actionSnapshot: githubSnapshotSchema.strip(),
        github: githubAccountsSchema.strip().extend({
          connectsAccount: z.literal(true).optional().catch(undefined),
          signIn: githubSignInSchema.strip().optional().catch(undefined),
          accounts: z.array(
            githubConnectorAccountSchema
              .strip()
              .extend(githubAccountDetailShape(true)),
          ),
        }),
      })
      .refine(hasConsistentGithubStatus),
  ]),
);
export type EnvironmentConnectorSummary = z.infer<
  typeof environmentConnectorSummarySchema
>;

export type ConnectorServiceConnection =
  | "connected"
  | "partly_connected"
  | "not_connected";

/**
 * How much of a service is connected. A null part is not offered. A part that
 * waits for approval is held without being connected, so a service with one
 * is partly connected.
 */
export function connectorServiceConnection(
  connector: EnvironmentConnectorSummary,
): ConnectorServiceConnection {
  const parts = [connector.tools, connector.events].flatMap((part) =>
    part === null ? [] : [part.status],
  );
  if (parts.every((status) => status === "connected")) return "connected";
  return parts.some((status) => status !== "disconnected")
    ? "partly_connected"
    : "not_connected";
}

/**
 * The tools server of a service that ended the access, while the service offers
 * no tools. Only Connect on the service brings its browser sign-in back, so it is
 * then no connector of its own, though a server list read earlier can still show
 * it signed in. A server with a credential of its own stays a connector: the
 * caller keeps it. Null for Slack, whose tools can keep a sign-in of their own.
 */
export function endedToolsServerId(
  connector: EnvironmentConnectorSummary,
): string | null {
  const { catalogueId, tools, events, actionSnapshot } = connector;
  const install = events?.installs[0];
  const ended =
    install?.access === "ended" ||
    (install?.status === "disconnected" &&
      (install.statusReason === CONNECTOR_ACCESS_ENDED ||
        install.statusReason === "credential_revoked"));
  return ended && tools === null && catalogueId !== "slack"
    ? (actionSnapshot.tools?.serverId ?? null)
    : null;
}

/**
 * Whether the connection to Jira that bots share is there and needs a sign-in.
 * One that ended, or never was, also reads `disconnected`: only one whose
 * sign-in was lost gives a reason.
 */
export function sharedJiraNeedsSignIn({
  events,
}: EnvironmentConnectorSummary): boolean {
  if (events === null || events.status === "connected") return false;
  return (
    events.status === "awaiting_approval" ||
    events.installs.some(({ statusReason }) => statusReason !== null)
  );
}

export const environmentConnectorsResponseSchema = lazySchema(() =>
  z.strictObject({
    connectors: z.array(environmentConnectorSummarySchema),
  }),
);
export const environmentConnectorsResponseReaderSchema = lazySchema(() =>
  environmentConnectorsResponseSchema.strip().extend({
    connectors: z.array(environmentConnectorSummaryReaderSchema),
  }),
);
export type EnvironmentConnectorsResponse = z.infer<
  typeof environmentConnectorsResponseSchema
>;
