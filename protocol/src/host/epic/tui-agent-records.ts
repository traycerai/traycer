import { z } from "zod";
import { agentModeSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  agentSessionLastExitSchema,
  agentSessionStateSchema,
} from "@traycer/protocol/host/agent-session-state";
import { worktreeBindingWorkspaceModeSchema } from "@traycer/protocol/host/worktree-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// The terminal-agent row shapes of the retired `epic.listTuiAgents` read. No
// method carries them any more; the host still builds them for its internal
// record deltas and the outbox's validity gate.

/**
 * One terminal agent, as the serving host's registry knows it.
 *
 * Field-for-field what the renderer's terminal slice renders plus the launch
 * fields it forwards - i.e. the persisted record MINUS the host-internal
 * bookkeeping that must never reach a client (`pinnedUserProviderHandle`,
 * `lastDeliveredRolesDigest`, `pendingForkSourceHarnessSessionId`).
 *
 * `archived` / `archivedAt` ship as the same pair the chat row carries and
 * for the same reason: the boolean is the rendering-authoritative field every
 * plane can answer; the timestamp is display metadata.
 *
 * `revision` is the row's per-record monotonic staleness test (the registry
 * head seq), exactly as on `chatRecordSummarySchema`: a consumer applies an
 * upsert only when its revision strictly exceeds the one held.
 */
export const tuiAgentRecordSummarySchema = lazySchema(() =>
  z.object({
    tuiAgentId: z.string().min(1),
    /** IDENTITY-BEARING, as on the chat row - never render, always key. */
    ownerUserId: z.string().min(1),
    /**
     * The BINDING host - the record is bound to it for life. Non-empty like the
     * owner: a row with no binding could not be addressed by any affordance.
     */
    hostId: z.string().min(1),
    /**
     * The harness discriminator, an OPEN string on the wire so a newer host's
     * vendor still parses; clients narrow through their own harness catalog
     * and drop what they cannot dispatch.
     */
    harnessId: z.string().min(1),
    harnessSessionId: z.string().nullable(),
    parentId: z.string().nullable(),
    title: z.string(),
    isTitleEditedByUser: z.boolean(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    archived: z.boolean(),
    archivedAt: z.number().int().nonnegative().nullable(),
    workspaceFolders: z.array(z.string()),
    workspaceMode: worktreeBindingWorkspaceModeSchema.nullable(),
    model: z.string().nullable(),
    reasoningEffort: z.string().nullable(),
    agentMode: agentModeSchema,
    profileId: z.string().nullable(),
    terminalAgentArgs: z.string().nullable(),
    terminalShellCommand: z.string().nullable(),
    terminalShellArgs: z.array(z.string()).nullable(),
    revision: z.number().int().nonnegative(),
  }),
);
export type TuiAgentRecordSummary = z.infer<typeof tuiAgentRecordSummarySchema>;

/**
 * The `@1.1` row: the `@1.0` summary plus its ORIGIN.
 *
 * `docResident: true` means this row was read out of the epic doc's
 * `tuiAgents` map, not the chat registry - an agent bound to a peer host that
 * has not upgraded, which this host may read but must never adopt or write.
 *
 * ## Why the client is told, rather than handed a seamless union
 *
 * A `@1.0` client derived exactly this bit from its own doc replica, and the
 * GUI still routes on it (`isDocOnlyTerminalAgent`): a doc-resident agent is
 * NOT addressable through the registry-backed affordances, so a client that
 * cannot tell the two apart would route its reparent to `epic.reparentChat`
 * with an id naming no registry chat. Serving the union without the marker
 * would fix the disappearance and silently introduce that mis-route, which is
 * the worse bug of the two - it fails on write instead of on render.
 *
 * So the marker is not metadata. It is the doc-replica-derived distinction,
 * preserved for a client that no longer has a doc replica to derive it from.
 */
export const tuiAgentRecordSummaryV11Schema = lazySchema(() =>
  tuiAgentRecordSummarySchema.extend({
    docResident: z.boolean(),
  }),
);
export type TuiAgentRecordSummaryV11 = z.infer<
  typeof tuiAgentRecordSummaryV11Schema
>;

/**
 * WHERE a served row came from, and therefore WHAT it can honestly carry.
 *
 * - `registry` - this host's own chat registry. The authoritative row, with the
 *   full resume metadata; the serving host may write it.
 * - `doc`      - still frozen in the epic doc's `tuiAgents` map, because its
 *   binding host has not upgraded. Full-shaped, read-only, and NOT addressable
 *   through the registry affordances (this is exactly `@1.1`'s `docResident`).
 * - `cloud`    - a READ-ONLY REPLICA of a terminal agent owned by ANOTHER of
 *   the viewer's hosts, pulled from this host's per-viewer change feed. Narrow
 *   by construction - see {@link tuiAgentRecordSummaryV12CloudSchema}.
 *
 * ## Why an enum and not a second boolean beside `docResident`
 *
 * `docResident` answers one question ("is this the doc's frozen copy") and the
 * phase-2 population needs a second, structurally different answer ("does this
 * row carry the fields at all"). Two independent booleans would admit
 * combinations that cannot exist (`docResident && cloud`) and would leave the
 * shape of a row derivable only by inspecting its keys. One closed
 * discriminator names the three populations that exist and nothing else, and it
 * is what the row union below discriminates ON, so the type system carries the
 * distinction rather than a convention.
 *
 * `docResident` stays on the two full-shaped arms and is NOT removed: a `@1.1`
 * peer's schema requires it, and minors inside a major are additive - there is
 * no per-minor response downgrade to strip a field back in.
 */
export const tuiAgentRecordOriginSchema = lazySchema(() =>
  z.enum(["registry", "doc", "cloud"] as const),
);
export type TuiAgentRecordOrigin = z.infer<typeof tuiAgentRecordOriginSchema>;

/**
 * The `@1.1` row, marked as the serving host's own registry row.
 *
 * `docResident` stays `z.boolean()` and is deliberately NOT pinned to
 * `z.literal(false)` on this arm, even though a registry row always answers
 * false. Pinning it would NARROW a released field, which is a reduction a minor
 * may not make - and, concretely, it would stop the `@1.1` row shape from
 * projecting onto this arm, which is the whole basis on which the additivity
 * check admits the widening. The invariant is enforced where the row is BUILT.
 */
export const tuiAgentRecordSummaryV12RegistrySchema = lazySchema(() =>
  tuiAgentRecordSummaryV11Schema.extend({
    origin: z.literal("registry"),
  }),
);
export type TuiAgentRecordSummaryV12Registry = z.infer<
  typeof tuiAgentRecordSummaryV12RegistrySchema
>;

/** The `@1.1` row, marked as the doc map's frozen copy. `docResident` is `true`. */
export const tuiAgentRecordSummaryV12DocSchema = lazySchema(() =>
  tuiAgentRecordSummaryV11Schema.extend({
    origin: z.literal("doc"),
  }),
);
export type TuiAgentRecordSummaryV12Doc = z.infer<
  typeof tuiAgentRecordSummaryV12DocSchema
>;

/**
 * A terminal agent owned by ANOTHER of the viewer's hosts, as this host's
 * record inbox replicated it - the phase-2 roster row.
 *
 * ## Why it is a NARROW arm and not the released row with holes punched in it
 *
 * The replica's whole content is the cloud metadata projection, and that
 * projection does not carry `workspaceFolders` or `agentMode`, both REQUIRED on
 * the released row. Relaxing them there was the alternative and is rejected: a
 * `registry` row's consumers are real (the fork dialog seeds its workspace from
 * `workspaceFolders`), so making them nullable would push a "may be absent"
 * check into every local-row call site to describe a population those call sites
 * never see. A separate arm states the same fact once, in the type.
 *
 * Nothing functional is lost on this arm. `agentMode` is hardcoded `"regular"`
 * at launch and `workspaceFolders` is deliberately never read for a launch cwd;
 * a replica cannot be launched, resumed or forked from here regardless - see
 * `harnessSessionId` below.
 *
 * ## The absent field that is load-bearing: `harnessSessionId`
 *
 * There is none, and there never can be: the provider CLI's resumable session id
 * is host-local state that does not cross the metadata projection. That is what
 * makes "clone this agent onto my machine" structurally impossible rather than
 * merely unimplemented, and it is also the no-double-driver safety property -
 * one driver per provider CLI session, by construction. Access to a replica is
 * LIVE-ONLY, through its own binding host; there is no published-copy tier.
 *
 * `harnessId` is NULLABLE here where the released row requires it: it is read
 * off the cloud row's `runSettingsSummary`, which a row written before that
 * field existed does not carry. A client that cannot name the harness renders
 * the row without a harness mark rather than dropping the agent from the roster.
 *
 * `archived` ships without `archivedAt` for the same reason the chat row's
 * timestamp is null on a replica: the cloud row stores the BOOLEAN, and the
 * timestamp is a host-registry fact that never crosses. The boolean is the
 * rendering-authoritative field, so the arm loses nothing by omitting a key it
 * could only ever answer `null` for.
 */
export const tuiAgentRecordSummaryV12CloudSchema = lazySchema(() =>
  z.object({
    origin: z.literal("cloud"),
    tuiAgentId: z.string().min(1),
    /** IDENTITY-BEARING, as on every other row - never render, always key. */
    ownerUserId: z.string().min(1),
    /** The BINDING host: the machine this agent lives on and is addressed through. */
    hostId: z.string().min(1),
    /** From the cloud row's `runSettingsSummary`; see the header. */
    harnessId: z.string().min(1).nullable(),
    parentId: z.string().nullable(),
    title: z.string(),
    isTitleEditedByUser: z.boolean(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    archived: z.boolean(),
    revision: z.number().int().nonnegative(),
  }),
);
export type TuiAgentRecordSummaryV12Cloud = z.infer<
  typeof tuiAgentRecordSummaryV12CloudSchema
>;

/**
 * The `@1.2` row: the three populations a host can serve, discriminated.
 *
 * A NEW schema rather than an edit of {@link tuiAgentRecordSummaryV11Schema},
 * on the same rule `@1.1` followed: the `@1.1` response and the frozen `@1.1`
 * STREAM FRAME both embed the older consts by reference, so mutating one in
 * place would silently change a released shape.
 */
export const tuiAgentRecordSummaryV12Schema = lazySchema(() =>
  z.discriminatedUnion("origin", [
    tuiAgentRecordSummaryV12RegistrySchema,
    tuiAgentRecordSummaryV12DocSchema,
    tuiAgentRecordSummaryV12CloudSchema,
  ]),
);
export type TuiAgentRecordSummaryV12 = z.infer<
  typeof tuiAgentRecordSummaryV12Schema
>;

/**
 * The `@1.2` registry row plus the session facet.
 *
 * A NEW const rather than an edit of {@link tuiAgentRecordSummaryV12RegistrySchema}
 * for the reason `@1.2` gives for not editing `@1.1`'s: the `@1.2` response
 * AND the frozen `@1.2`/`@1.3` STREAM FRAME SETS embed that const by
 * reference, so mutating it in place would rewrite four released shapes at
 * once.
 *
 * Both fields are plain added keys - an older peer's schema strips them.
 */
export const tuiAgentRecordSummaryV13RegistrySchema = lazySchema(() =>
  tuiAgentRecordSummaryV12RegistrySchema.extend({
    sessionState: agentSessionStateSchema.nullable(),
    lastExit: agentSessionLastExitSchema.nullable(),
  }),
);
export type TuiAgentRecordSummaryV13Registry = z.infer<
  typeof tuiAgentRecordSummaryV13RegistrySchema
>;

/**
 * The `@1.2` doc row plus the session facet, which on this arm is always
 * `null` in practice.
 *
 * The fields are carried anyway rather than left off the arm: a consumer reads
 * `row.sessionState` without first asking which population the row came from,
 * and `null` already means "this host cannot know" - which is exactly true of
 * a doc-resident entry, whose binding host has not upgraded far enough to
 * stamp anything. Narrowing the arm to `z.null()` would state a fact about
 * every future host's behaviour that this contract has no business promising.
 */
export const tuiAgentRecordSummaryV13DocSchema = lazySchema(() =>
  tuiAgentRecordSummaryV12DocSchema.extend({
    sessionState: agentSessionStateSchema.nullable(),
    lastExit: agentSessionLastExitSchema.nullable(),
  }),
);
export type TuiAgentRecordSummaryV13Doc = z.infer<
  typeof tuiAgentRecordSummaryV13DocSchema
>;

/**
 * The `@1.2` cloud row plus the session facet, `null` until the metadata
 * projection carries it.
 *
 * A replica's whole content is the cloud metadata row, and that row has no
 * such field today - so this arm reads `null` and its tile keeps the banner it
 * has. The field is present for the same reason it is on the doc arm: one
 * accessor across the three populations, and `null` already says the honest
 * thing. Carrying the facet across hosts is a server change and stays a
 * follow-up; when it lands it needs no protocol move, because the arm already
 * has somewhere to put the answer.
 */
export const tuiAgentRecordSummaryV13CloudSchema = lazySchema(() =>
  tuiAgentRecordSummaryV12CloudSchema.extend({
    sessionState: agentSessionStateSchema.nullable(),
    lastExit: agentSessionLastExitSchema.nullable(),
  }),
);
export type TuiAgentRecordSummaryV13Cloud = z.infer<
  typeof tuiAgentRecordSummaryV13CloudSchema
>;

/** The `@1.3` row: the same three populations, each carrying the facet. */
export const tuiAgentRecordSummaryV13Schema = lazySchema(() =>
  z.discriminatedUnion("origin", [
    tuiAgentRecordSummaryV13RegistrySchema,
    tuiAgentRecordSummaryV13DocSchema,
    tuiAgentRecordSummaryV13CloudSchema,
  ]),
);
export type TuiAgentRecordSummaryV13 = z.infer<
  typeof tuiAgentRecordSummaryV13Schema
>;
