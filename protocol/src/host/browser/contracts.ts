/**
 * `browser.sessions@2.1` and `browser.screencast@2.1` - browser stream
 * contracts between the GUI and host-owned headless browser sessions.
 *
 * These are intentionally stream-only additions. `@1.0` shipped in the
 * v1.3.0 release and is frozen in `contracts-v1.ts`; this file is the live
 * `@2.0` line, opened because the Start Page addresses the device's epic-less
 * `independent` inventory - a breaking change to every open request - and
 * carrying the placement handoff token, window-bound tabs and the `attachTab`
 * / `moveTab` frames with it. From here, additive changes use negotiated
 * minors with version-gated emission; breaking semantics require another
 * separately served major.
 */
import { z } from "zod";
import {
  defineRpcContract,
  defineDowngradePath,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  BROWSER_CDP_V211_COMMAND_KINDS,
  BROWSER_CDP_V212_COMMAND_KINDS,
  BROWSER_CLIPBOARD_TEXT_MAX_LENGTH,
  browserCdpCommandSchema,
  browserCdpCommandV211Schema,
  browserCdpCommandV29Schema,
  browserCdpResultV29Schema,
  browserTouchMenuActionSchema,
  type BrowserCdpCommand,
  type BrowserCdpV211CommandKind,
  type BrowserCdpV212CommandKind,
  browserCdpCommandV23Schema,
  browserCdpCommandV20Schema,
  browserCdpResultSchema,
  browserCdpResultV211Schema,
  browserCdpResultV23Schema,
  browserCdpResultV20Schema,
  browserCdpTargetSchema,
  projectBrowserCdpCommandToV20,
  projectBrowserCdpResultToV20,
} from "@traycer/protocol/host/browser/cdp-contracts";
import { browserCompositionOperationSchema } from "@traycer/protocol/host/browser/composition";
import {
  BROWSER_TEXT_EDIT_LIMIT,
  browserFieldHintsSchema,
  browserFieldReaderSampleSchema,
  browserFieldRectSchema,
  browserTextEditSelectionSchema,
} from "@traycer/protocol/host/browser/field-reader";
import {
  BROWSER_VIEWPORT_MAX_EDGE,
  browserViewportGeometrySchema,
  browserViewportIntentSchema,
  browserViewportStateSchema,
  browserViewportStateV28Schema,
} from "@traycer/protocol/host/browser/viewport";
import { hostResourceScopeSchema } from "@traycer/protocol/host/resource-scope";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// The curated CDP vocabulary lives in its own module (it is addressed
// independently of either stream contract) but stays part of this module's
// public surface, so every consumer keeps one import path.
export * from "@traycer/protocol/host/browser/cdp-contracts";
export * from "@traycer/protocol/host/browser/viewport";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

const binaryFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(true)),
} as const;

const requestFrameFields = {
  ...textFrameFields,
  requestId: lazySchema(() => z.string()),
} as const;

const browserSessionReferenceFields = {
  sessionId: lazySchema(() => z.string()),
} as const;

const browserOriginTierSchema = lazySchema(() => z.enum(["dev", "external"]));
export type BrowserOriginTier = z.infer<typeof browserOriginTierSchema>;

const browserSessionStatusSchema = lazySchema(() =>
  z.enum([
    "provisioning",
    "ready",
    "navigating",
    "closing",
    "crashed",
    // A durable tab whose replaceable native/headless runtime is not currently
    // attached. Its logical identity remains available for on-demand activation.
    "dormant",
  ]),
);
export type BrowserSessionStatus = z.infer<typeof browserSessionStatusSchema>;

const browserSessionClosedReasonSchema = lazySchema(() =>
  z.enum(["completed", "idle-ttl", "evicted", "crashed"]),
);
export type BrowserSessionClosedReason = z.infer<
  typeof browserSessionClosedReasonSchema
>;

/** Profile controls credential sharing, not logical session identity. */
export const browserSessionProfileKindSchema = lazySchema(() =>
  z.enum(["primary", "isolated"]),
);
export type BrowserSessionProfileKind = z.infer<
  typeof browserSessionProfileKindSchema
>;

/** Attribution for one in-flight tab action; this grants no lock or lease. */
const browserTabDriverSchema = lazySchema(() =>
  z
    .object({
      chatId: z.string(),
      agentRunId: z.string().nullable(),
      requestId: z.string(),
    })
    .strict(),
);
export type BrowserTabDriver = z.infer<typeof browserTabDriverSchema>;

/**
 * Where a tab's native Electron page is currently drawn, when live on a
 * desktop route.
 *
 * `deviceLabel` is display text declared by the desktop's readiness frame (never
 * an address or routing token). `null` when headless or dormant.
 */
export const browserTabNativePlacementSchema = lazySchema(() =>
  z
    .object({
      locality: z.enum(["home", "remote"]),
      deviceLabel: z.string().nullable(),
    })
    .strict(),
);
export type BrowserTabNativePlacement = z.infer<
  typeof browserTabNativePlacementSchema
>;

function browserTabInfoV24Fields() {
  return {
    tabId: z.string(),
    url: z.string(),
    originTier: browserOriginTierSchema,
    status: browserSessionStatusSchema,
    title: z.string().nullable(),
    // Live discovery hint only: the currently viewed/MRU visible tile, or an
    // active headless screencast peek. It grants no control capability.
    viewed: z.boolean(),
    drivenBy: z.array(browserTabDriverSchema),
    /**
     * Which desktop window's native route currently holds this tab's binding,
     * or `null` for a tab no route holds (headless, dormant, or bound nowhere
     * yet). Native routes are elected per scope AND window, so a tab of a
     * shared session can be live in one window while another window shows it
     * as elsewhere - which is a fact the client must be TOLD, not one it can
     * infer from how long a binding has taken to arrive.
     *
     * `.default(null)` rather than required, and the reason is mechanical: the
     * schema is `.strict()` and the GUI's stream client DROPS any frame that
     * fails to parse, so a host that does not emit this field yet would blank
     * every tile in the panel rather than degrade one branch of one tile.
     */
    boundWindowId: z.string().nullable().default(null),
  };
}

/** Frozen 2.0-2.4 tab shape (without `nativePlacement`). */
export const browserTabInfoV24Schema = lazySchema(() =>
  z.object(browserTabInfoV24Fields()).strict(),
);
export type BrowserTabInfoV24 = z.infer<typeof browserTabInfoV24Schema>;

/** One page, addressed by a durable host-minted id rather than a CDP id. */
const browserTabInfoV28Schema = lazySchema(() =>
  z
    .object({
      ...browserTabInfoV24Fields(),
      nativePlacement: browserTabNativePlacementSchema.nullable().default(null),
    })
    .strict(),
);
const browserTabInfoSchema = lazySchema(() =>
  browserTabInfoV28Schema.extend({
    /**
     * An agent is acting on this tab now (an agent-opened tab with an open
     * action burst). The page keeps its size until the burst ends: a viewer
     * that does not hold the tab neither claims it nor resizes it meanwhile.
     * From `browser.sessions@2.10` every viewer's input is admitted while it
     * is true; before that, a viewer that does not hold the tab needs
     * `takeOverTab`. The host republishes the row when it changes.
     */
    agentDriven: z.boolean(),
  }),
);
export type BrowserTabInfo = z.infer<typeof browserTabInfoSchema>;

/** Frozen 2.0-2.4 session info shape. */
export const browserSessionInfoV24Schema = lazySchema(() =>
  z
    .object({
      sessionId: z.string(),
      scope: hostResourceScopeSchema,
      hostId: z.string(),
      profile: browserSessionProfileKindSchema,
      lastActivityAt: z.number(),
      runtime: z
        .object({
          kind: z.enum(["headless", "electron", "dormant"]),
          revision: z.number().int().nonnegative(),
        })
        .strict(),
      tabs: z.array(browserTabInfoV24Schema),
    })
    .strict(),
);
export type BrowserSessionInfoV24 = z.infer<typeof browserSessionInfoV24Schema>;

/**
 * Who opened a browser session: a person, through `browser.sessions` (`user`),
 * or an agent, through its browser REPL (`agent`). Recorded once, when the
 * session is created: a tab an agent later opens in a person's session, or a
 * wake, leaves it as it was.
 */
export const browserSessionOpenerSchema = lazySchema(() =>
  z.enum(["user", "agent"]),
);
export type BrowserSessionOpener = z.infer<typeof browserSessionOpenerSchema>;

/**
 * A group of tabs sharing one browser profile, addressed under the owner's
 * scope: one epic's tabs, or the epic-less `independent` inventory a device's
 * Start Page owns.
 */
const browserSessionInfoV28Schema = lazySchema(() =>
  z
    .object({
      sessionId: z.string(),
      scope: hostResourceScopeSchema,
      hostId: z.string(),
      profile: browserSessionProfileKindSchema,
      lastActivityAt: z.number(),
      runtime: z
        .object({
          kind: z.enum(["headless", "electron", "dormant"]),
          revision: z.number().int().nonnegative(),
        })
        .strict(),
      tabs: z.array(browserTabInfoV28Schema),
      /**
       * `.default("agent")`: a session nothing recorded an opener for is
       * treated as an agent's, so nothing offered only on a person's own
       * session appears for it.
       */
      openedBy: browserSessionOpenerSchema.default("agent"),
    })
    .strict(),
);
const browserSessionInfoSchema = lazySchema(() =>
  browserSessionInfoV28Schema.extend({ tabs: z.array(browserTabInfoSchema) }),
);
export type BrowserSessionInfo = z.infer<typeof browserSessionInfoSchema>;

/** One tab addressed through its owning session. */
export const browserTabIdentitySchema = lazySchema(() =>
  z
    .object({
      sessionId: z.string(),
      tabId: z.string(),
    })
    .strict(),
);
export type BrowserTabIdentity = z.infer<typeof browserTabIdentitySchema>;

/**
 * What a successful `openTab` answers with: the tab, and - when serving the
 * open took a shared session off the desktop's native runtime so that THIS
 * client could see it - a token naming the open to the host.
 *
 * The host keeps that session where the opener can receive pixels until a
 * `browser.screencast` presenting the token is served. Session updates are
 * broadcast to every subscriber in the scope, so another client can start
 * watching the new tab before its opener does; without the token its pixels
 * say nothing about whether the opener has seen any, and only a viewer
 * presenting it counts. `null` when the open owed nobody a placement - a
 * client on the host's own machine watches the native runtime directly - so
 * there is nothing to hand off.
 */
export const browserOpenedTabSchema = lazySchema(() =>
  z
    .object({
      ...browserTabIdentitySchema.shape,
      handoffToken: z.string().nullable(),
    })
    .strict(),
);
export type BrowserOpenedTab = z.infer<typeof browserOpenedTabSchema>;

/**
 * `scope` is the stream's sole authorization and routing scope: one
 * subscription speaks for one epic's browser inventory, or for the device's
 * epic-less `independent` one, and never for both.
 *
 * The client supplies only the discriminant (and an epic id when there is
 * one). The authenticated user is re-derived host-side on every access check,
 * so nothing about ownership travels on this request.
 */
export const browserSessionsOpenRequestSchema = lazySchema(() =>
  z
    .object({
      scope: hostResourceScopeSchema,
    })
    .strict(),
);
export type BrowserSessionsOpenRequest = z.infer<
  typeof browserSessionsOpenRequestSchema
>;

/**
 * Deliberately NOT `.strict()`: Chrome emits cookie fields the contract does
 * not model (`_crHasCrossSiteAncestor`, …) and they change between Chromium
 * majors. Unknown keys are stripped, not rejected - a strict parse here failed
 * every capture and materialized native tabs logged out.
 *
 * `partitionKey` IS modelled, because dropping it silently merges a partitioned
 * cookie into the unpartitioned jar on restore. It is the storage-state STRING
 * form; a producer holding CDP's `{topLevelSite, hasCrossSiteAncestor}` object
 * must flatten it before it reaches this schema, and Electron's cookies API has
 * no partition key at all, so its producers send `null`.
 *
 * Known fidelity limit of that string form: Playwright flattens CDP's
 * `CookiePartitionKey` to `topLevelSite` and drops `hasCrossSiteAncestor`
 * (which arrives as one of the stripped `_cr*` extras). A cookie partitioned
 * with a cross-site ancestor therefore re-seeds into the neighbouring
 * `hasCrossSiteAncestor: false` partition - still partitioned, so not a
 * cross-site leak, just fidelity loss the wire's declared string form cannot
 * express.
 *
 * It defaults rather than being required: a peer built before CHIPS identity
 * existed omits the field entirely, and requiring it would fail the whole frame
 * parse. Frame drops are silent on both sides, so a required field here turned
 * a version skew into an inert "+ Add browser" button. Absent means
 * unpartitioned - the same thing those producers meant by sending `null`.
 */
export const browserStorageCookieSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    path: z.string(),
    expires: z.number(),
    httpOnly: z.boolean(),
    secure: z.boolean(),
    sameSite: z.enum(["Strict", "Lax", "None"]),
    partitionKey: z.string().nullable().default(null),
  }),
);
export type BrowserStorageCookie = z.infer<typeof browserStorageCookieSchema>;

export const browserStorageLocalStorageEntrySchema = lazySchema(() =>
  z
    .object({
      name: z.string(),
      value: z.string(),
    })
    .strict(),
);
export type BrowserStorageLocalStorageEntry = z.infer<
  typeof browserStorageLocalStorageEntrySchema
>;

export const browserStorageOriginSchema = lazySchema(() =>
  z
    .object({
      origin: z.string(),
      localStorage: z.array(browserStorageLocalStorageEntrySchema),
    })
    .strict(),
);
export type BrowserStorageOrigin = z.infer<typeof browserStorageOriginSchema>;

export const browserStorageStateSchema = lazySchema(() =>
  z
    .object({
      cookies: z.array(browserStorageCookieSchema),
      origins: z.array(browserStorageOriginSchema),
    })
    .strict(),
);
export type BrowserStorageState = z.infer<typeof browserStorageStateSchema>;

/** Unpartitioned cookie identity: exactly what a tombstone is keyed by. */
export const browserCookieKeySchema = lazySchema(() =>
  z
    .object({
      domain: z.string(),
      name: z.string(),
      path: z.string(),
    })
    .strict(),
);
export type BrowserCookieKey = z.infer<typeof browserCookieKeySchema>;

/**
 * A key the sender watched leave its own jar, and which copy of the cookie it
 * was (`browser.sessions@2.7`).
 *
 * `valueDigest` is the removed cookie's value as
 * `cookie-value-digest.ts` hashes it, taken from the removal event itself. A
 * home removes its own copy of the key only when that copy hashes the same:
 * a tab restored with a stale copy of a session, signed out by the site,
 * must not end the newer session the home holds under the same key. `null`
 * from a sender that predates 2.7, whose removal stays unconditional.
 */
export const browserRemovedCookieKeySchema = lazySchema(() =>
  z
    .object({
      domain: z.string(),
      name: z.string(),
      path: z.string(),
      valueDigest: z.string().nullable().default(null),
    })
    .strict(),
);
export type BrowserRemovedCookieKey = z.infer<
  typeof browserRemovedCookieKeySchema
>;

/**
 * A key the sender watched leave its shared `primary` jar
 * (`browser.sessions@2.7`).
 *
 * `withinRemovalGrace` marks a removal made in the first minute after the
 * sender's observer attached. A home on 2.7 or later reads nothing into it. A
 * home on 2.6 or older was built expecting removals from that minute to be
 * held back, so a sender drops marked removals when it projects a frame for
 * such a home (`projectBrowserSessionsClientFrameToV26`).
 */
export const browserPrimaryProfileRemovedCookieKeySchema = lazySchema(() =>
  z
    .object({
      ...browserRemovedCookieKeySchema.shape,
      withinRemovalGrace: z.boolean().default(false),
    })
    .strict(),
);
export type BrowserPrimaryProfileRemovedCookieKey = z.infer<
  typeof browserPrimaryProfileRemovedCookieKeySchema
>;

/** Frozen 2.0-2.6 `primaryProfileDelta` shape (keys without a value digest). */
export const browserPrimaryProfileDeltaV26Schema = lazySchema(() =>
  z
    .object({
      domain: z.string(),
      cookies: z.array(browserStorageCookieSchema),
      removedKeys: z.array(browserCookieKeySchema),
      /** When the window opened, from the sender's clock. */
      issuedAt: z.number(),
    })
    .strict(),
);
export type BrowserPrimaryProfileDeltaV26 = z.infer<
  typeof browserPrimaryProfileDeltaV26Schema
>;

/**
 * One coalescing window's worth of cookie change for a single registrable
 * domain (`registrable-domain.ts` derives it on both ends). The two lists
 * answer two different questions and neither can stand in for the other.
 *
 * `cookies` is the **complete** picture of the domain after the window (every
 * cookie its subtree holds), not just the ones that changed. It is what lets
 * the host *reconcile* its cache by absence - the store converging on the
 * desktop's jar.
 *
 * `removedKeys` names what the sender watched **disappear from its own jar**
 * during the window. That is the only logout evidence on this frame:
 * reconciliation buries cookies for all sorts of innocent reasons (a headless
 * context contributed a cookie this desktop never had), so the host propagates
 * a sign-out to live sessions from `removedKeys` alone and never from what a
 * merge happened to tombstone. A session cookie's removal is named only to a
 * home on `browser.sessions@2.7` or later; an older home learns of it by
 * absence, as it always has.
 */
export const browserPrimaryProfileDeltaSchema = lazySchema(() =>
  z
    .object({
      ...browserPrimaryProfileDeltaV26Schema.shape,
      removedKeys: z.array(browserPrimaryProfileRemovedCookieKeySchema),
    })
    .strict(),
);
export type BrowserPrimaryProfileDelta = z.infer<
  typeof browserPrimaryProfileDeltaSchema
>;

/**
 * Whole-partition cookie snapshot sent once at attach for a remote desktop
 * partition. Never removes by absence: the host only adds/replaces named
 * cookies into that home's own remote-partition slice.
 */
export const browserRemotePartitionCookiesSnapshotSchema = lazySchema(() =>
  z
    .object({
      cookies: z.array(browserStorageCookieSchema),
      /** When the partition was read, from the sender's clock. */
      capturedAt: z.number(),
    })
    .strict(),
);
export type BrowserRemotePartitionCookiesSnapshot = z.infer<
  typeof browserRemotePartitionCookiesSnapshotSchema
>;

/** Frozen 2.6 `remotePartitionCookiesDelta` shape (keys without a value digest). */
export const browserRemotePartitionCookiesDeltaV26Schema = lazySchema(() =>
  z
    .object({
      domain: z.string(),
      cookies: z.array(browserStorageCookieSchema),
      removedKeys: z.array(browserCookieKeySchema),
      /** When the window opened/captured, from the sender's clock. */
      capturedAt: z.number(),
    })
    .strict(),
);
export type BrowserRemotePartitionCookiesDeltaV26 = z.infer<
  typeof browserRemotePartitionCookiesDeltaV26Schema
>;

/**
 * One coalescing window's worth of cookie changes and witnessed removals for a
 * single registrable domain on a remote desktop partition. Unlike
 * `primaryProfileDelta`, this never removes by absence.
 */
export const browserRemotePartitionCookiesDeltaSchema = lazySchema(() =>
  z
    .object({
      ...browserRemotePartitionCookiesDeltaV26Schema.shape,
      removedKeys: z.array(browserRemovedCookieKeySchema),
      /**
       * Names this delta's removals, so the home can say its slice holds them
       * (`remotePartitionRemovalApplied`): a UUID the desktop mints exactly
       * when `removedKeys` is non-empty, `null` otherwise. The desktop sends
       * the delta unchanged until that answer arrives. A delta with removals
       * and no id is applied as before and never answered.
       */
      removalId: z.string().nullable().default(null),
    })
    .strict(),
);
export type BrowserRemotePartitionCookiesDelta = z.infer<
  typeof browserRemotePartitionCookiesDeltaSchema
>;

/**
 * Instruction to empty this home's own remote-partition slice without touching
 * the home's store key or main-jar copy. Frozen 2.6 shape, which its answer
 * `remotePartitionForgetApplied` echoes; 2.7 adds the writer.
 */
const browserForgetRemotePartitionCookiesV26Schema = lazySchema(() =>
  z
    .object({
      forgottenAt: z.number(),
    })
    .strict(),
);

/** {@link browserForgetRemotePartitionCookiesV26Schema} naming its desktop. */
export const browserForgetRemotePartitionCookiesSchema = lazySchema(() =>
  z
    .object({
      ...browserForgetRemotePartitionCookiesV26Schema.shape,
      /**
       * The desktop install that sent this forget: one random id, the same
       * on every home and window, so the home keeps each desktop's latest
       * forget apart and reads that desktop's re-send as a re-send. `null`
       * from a sender that names none. Unauthenticated: a wrong id can only
       * make a forget apply, or make that desktop's own re-send read as one.
       */
      writerId: z.string().min(1).nullable().default(null),
    })
    .strict(),
);
export type BrowserForgetRemotePartitionCookies = z.infer<
  typeof browserForgetRemotePartitionCookiesSchema
>;

/*
 * Wire bounds for the carry-over path. Both ends import these, so the
 * producer clamps against exactly the number the receiver enforces.
 *
 * They are exported constants rather than `.max()` on the schemas below, and
 * that is deliberate. A schema bound turns an over-bound frame into a silent
 * parse failure inside the stream transport: the receiver never sees the
 * frame, so it can neither WARN (keyed by `instance=`) nor emit the
 * `over-bound` reject trace these paths are diagnosed by, and these bugs were
 * found by trace forensics. The receiver counts and rejects instead.
 *
 * The two frames overflow in OPPOSITE directions, so they get two policies and
 * these must not be unified into one:
 *
 * - `primaryProfileObserved` over-bound: reject the WHOLE frame, apply none of
 *   it. Dropping an observation costs a re-login; applying an attacker-chosen
 *   prefix of one writes into the master jar. Failing closed is safe here.
 * - `primaryProfileForgetLedger` over-bound: apply EVERYTHING the digest
 *   carries, then WARN and trace the overflow. Never drop it. Rejecting a
 *   forget digest leaves every login it names alive on the host - a silent
 *   resurrection of exactly the sessions the user asked to be gone - so on
 *   this frame a whole-frame reject is the fail-OPEN direction and is
 *   forbidden.
 */

/**
 * Cookies one `primaryProfileObserved` frame may carry for its single
 * registrable domain. Chromium's own per-host cap is 180, so this leaves room
 * for a domain whose subtree spans several hostnames while still bounding what
 * one compromised host can write into the user's jar in a single frame - a
 * real sign-in is tens of cookies, not hundreds.
 */
export const BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES = 512;

/**
 * `primaryProfileObserved` frames one host may deliver in a single burst - the
 * attach replay, which is the only place a host has a whole SET of domains to
 * offer at once rather than the one domain a capture just changed.
 *
 * It is ONE number because it is a two-sided contract whose ends fail in
 * opposite directions when they disagree. The host paces its replay to stay at
 * or under it; the desktop's rate limiter must admit a burst of exactly this
 * size before it begins refusing. A limiter set
 * lower silently truncates a legitimate reconnect - the user stays signed out
 * on the very machine that asked for the replay, with nothing on either end
 * saying why - and a host pacing higher reaches the same outcome from the
 * other side.
 *
 * A host holding more marked domains than this sends the first burst and
 * leaves the rest for the next attach. That is safe precisely because the
 * replay is stateless and idempotent: a domain that did not fit is not lost,
 * only later.
 *
 * 64 is far above a realistic replay - a user's agents sign into a handful of
 * sites, not dozens - and far below what would read as a flood to a desktop
 * applying each frame through Chromium's own `cookies.set`.
 */
export const BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_BURST = 64;

/**
 * Per-domain entries one `primaryProfileForgetLedger` digest may carry. The
 * digest is a whole-ledger replacement rather than a delta, so the desktop
 * trims to this bound by first dropping the entries `forgetAllAt` already
 * covers (a domain forgotten before the last forget-all adds nothing to it)
 * and then the oldest remaining timestamps.
 *
 * That trim order has a cost worth naming: the oldest entries are exactly the
 * domains a long-disconnected host is most likely to still be holding, and a
 * trimmed digest is indistinguishable from a complete one on the wire - the
 * receiving host cannot tell that a forget it never heard about was dropped
 * on the way. The bound is set far above any real ledger so this stays
 * theoretical; if it ever starts biting, the fix is a bigger bound or a
 * lower-water compaction on the desktop, not a smarter host.
 */
export const BROWSER_FORGET_LEDGER_MAX_DOMAINS = 1_024;

/**
 * One headless-observed sign-in for a single registrable domain
 * (`registrable-domain.ts` derives it on both ends).
 *
 * Direction: host -> jar-authorized desktops. It is the first host->jar WRITE
 * direction the contract has ever had, so the desktop treats it as UNTRUSTED
 * input: it re-derives every cookie's registrable domain itself, drops the
 * frame when any cookie disagrees with `domain`, bounds it by
 * {@link BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES}, and applies what
 * survives through Chromium's own `cookies.set` validation.
 *
 * COOKIES ONLY - no `origins`/localStorage, and none may be added later.
 * localStorage has no per-key merge: the only
 * way to apply it is clear-and-reseed a whole origin, which is a second
 * implicit sign-out channel, and an unapplied `origins` array would just ship
 * every SPA's bearer tokens across the wire for nothing. localStorage
 * carry-over is future work, not a field this frame is missing.
 *
 * TRUST POSTURE - the absence of a removals field closes the EXPLICIT
 * sign-out channel, and that is all it closes. Do not read it as "this frame
 * cannot assert a logout": ONE IMPLICIT CHANNEL REMAINS. Chromium treats
 * setting an already-expired cookie as a DELETE of the matching one, and
 * `expires` here has no floor - the desktop's seed path passes any
 * non-negative value straight through to `cookies.set` as `expirationDate`.
 * So a cookie carrying `expires` at or before receive time is a removal
 * wearing a write's clothing.
 *
 * EXPIRED-COOKIE REJECTION (reason `expired-cookie`): the applier
 * MUST drop, per cookie, any cookie whose `expires >= 0 && expires <= now`
 * (seconds since epoch, the field's own unit; a NEGATIVE `expires` is the
 * session-cookie sentinel - the capture path writes `-1` - and is always
 * allowed through). The comparison is against RECEIVE time, so a parse-time
 * schema bound cannot decide it and this stays the applier's obligation. Drop
 * the cookie, not the frame: the rest of the observation is still a
 * legitimate sign-in.
 *
 * No contributor id: provenance is the sending host's identity on this
 * authenticated stream, which the desktop already knows and which a frame
 * field could only forge. No ordering field either, by design - there is no
 * sequence number, watermark or issue timestamp to compare, so protection
 * against a host replaying a stale contribution over a fresher jar is
 * entirely the REPLAY ORDERING's obligation, never a check the applier can
 * make from the frame's own contents.
 */
export const browserPrimaryProfileObservedSchema = lazySchema(() =>
  z
    .object({
      domain: z.string(),
      /** Every cookie the domain's subtree holds after the capture, not a delta. */
      cookies: z.array(browserStorageCookieSchema),
    })
    .strict(),
);
export type BrowserPrimaryProfileObserved = z.infer<
  typeof browserPrimaryProfileObservedSchema
>;

/** One site the user forgot, stamped by the forgetting desktop's own clock. */
export const browserForgetLedgerDomainSchema = lazySchema(() =>
  z
    .object({
      /** Registrable domain (eTLD+1) - never a cookie name, never a value. */
      domain: z.string(),
      forgottenAt: z.number(),
    })
    .strict(),
);
export type BrowserForgetLedgerDomain = z.infer<
  typeof browserForgetLedgerDomainSchema
>;

/**
 * The desktop's durable forget ledger, projected for ONE host: a set of
 * INSTRUCTIONS ("this site is gone", "everything before this was gone"), never
 * clock values for the receiver to reason about.
 *
 * Every timestamp on it comes from ONE clock - the authoring desktop's - and is
 * read only by that desktop. A host compares none of them: not against its own
 * clock, not against another desktop's ledger, and not against each other. It
 * clears what the digest names and answers with
 * `primaryProfileForgetLedgerAck`.
 *
 * WHAT `revision` IS FOR, and why this is not simply the whole ledger every
 * time. The ledger is monotonic and never
 * shrinks, so re-asserting all of it on every push would re-clear a site the
 * user has since signed back into - on every later forget action, forever. The
 * desktop therefore records what each host has ACKED and sends only the
 * entries above it, while `revision` always carries the ledger's current top:
 * the ack means "pruned through here", not "pruned what was in that frame". A
 * host that missed a push, or never acked one, is simply sent those entries
 * again on the next push, so the digest stays idempotent and needs no
 * host-side watermark.
 *
 * `forgetAllAt` is null both when the user has never forgotten everything AND
 * when this host has already acked the revision that carried it - the two are
 * the same instruction-set fact, "no forget-all for you in this digest". It is
 * required and explicitly nullable rather than defaulted: the frame carried it
 * as required from its first released version, so every peer on this line
 * sends it, and a default would quietly absorb a producer bug into "nothing
 * was ever forgotten" - the one wrong direction for this field. The original
 * note here rested the same conclusion on the contract being UNRELEASED,
 * which stopped being true; the field stays required because the line shipped
 * that way, not because nothing had shipped yet. `domains` is bounded by
 * {@link BROWSER_FORGET_LEDGER_MAX_DOMAINS}.
 */
export const browserForgetLedgerSchema = lazySchema(() =>
  z
    .object({
      forgetAllAt: z.number().nullable(),
      domains: z.array(browserForgetLedgerDomainSchema),
      /**
       * The authoring desktop's monotonic forget counter, bumped by every
       * forget-all and every clear-site. Desktop-local and never compared across
       * machines: a host only ever echoes it back on the ack.
       *
       * Bounded at the SCHEMA, unlike the payload bounds above, and for the
       * opposite reason. Those bound volume, where a silent parse failure would
       * cost the receiver its `over-bound` trace. This is a COUNTER the far end
       * stores and compares: a fractional or negative one is not a big frame to
       * refuse loudly, it is a value that poisons a watermark, and there is
       * nothing a peer could usefully do with it but drop the frame.
       */
      revision: z.number().int().nonnegative(),
    })
    .strict(),
);
export type BrowserForgetLedger = z.infer<typeof browserForgetLedgerSchema>;

const cdpRequestFrameFields = {
  ...requestFrameFields,
  tabId: lazySchema(() => z.string()),
  // Host resolves a durable Electron tabId to one exact native incarnation
  // before dispatch.
  registrationId: lazySchema(() => z.string()),
  target: browserCdpTargetSchema,
} as const;

/** `browser.sessions@2.0` to `@2.2`: the frozen twelve-command vocabulary. */
const browserCdpRequestFrameV20Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpRequest"),
      ...cdpRequestFrameFields,
      command: browserCdpCommandV20Schema,
    })
    .strict(),
);

/** `browser.sessions@2.3`: the vocabulary plus pointer input, history navigation and reload. */
const browserCdpRequestFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpRequest"),
      ...cdpRequestFrameFields,
      command: browserCdpCommandV23Schema,
    })
    .strict(),
);

const browserBurstOutcomeSchema = lazySchema(() =>
  z.enum(["finished", "closed", "crashed", "suspended"]),
);
export type BrowserBurstOutcome = z.infer<typeof browserBurstOutcomeSchema>;

const electronTabCreateReasonSchema = lazySchema(() =>
  z.enum([
    "session-bootstrap",
    "agent-open",
    "restore",
    // A `moveTab`: the guest already exists under ANOTHER window of the same
    // desktop, and this create asks main to transfer it to the sender's window
    // without touching its WebContents. Like `restore`, it may replace a birth
    // the window already holds for the tab - a window that moved a tab away
    // still remembers it, and the move back must not be refused for that.
    "move",
  ]),
);
export type ElectronTabCreateReason = z.infer<
  typeof electronTabCreateReasonSchema
>;

const electronTabCreateFailureCodeSchema = lazySchema(() =>
  z.enum(["identity_violation", "native_unavailable", "native_create_failed"]),
);
export type ElectronTabCreateFailureCode = z.infer<
  typeof electronTabCreateFailureCodeSchema
>;

// Reserved evolution room, not yet added:
// - A `downloadEvent` server frame for file downloads/uploads (deferred); the
//   honest unsupported toast stays until then.
/**
 * The host's verdict on one `captureTabPreview`. Snapshot-only cross-host
 * context: a still, a url and a title, never a drive
 * handle. `ok: false` is an ordinary answer carrying `reason` and nothing else
 * - notably a dormant tab, which is reported rather than woken.
 */
export const browserTabPreviewSchema = lazySchema(() =>
  z
    .object({
      ok: z.boolean(),
      /** Base64 JPEG, capped host-side to the wire bound below. */
      screenshotBase64: z.string().max(2_097_152).nullable(),
      // Deliberately uncapped: a real `data:`/`blob:` url or a long title would
      // otherwise fail the whole frame's parse and the picker would just wait
      // out its timeout. Only the screenshot is bounded, and the host clamps
      // that at the producer.
      url: z.string().nullable(),
      title: z.string().nullable(),
      reason: z.string().nullable(),
    })
    .strict(),
);
export type BrowserTabPreview = z.infer<typeof browserTabPreviewSchema>;

/** Who opened the tab: the agent driving the session, or the page itself. */
const browserTabOpenedSourceSchema = lazySchema(() =>
  z.enum(["agent", "page"]),
);
export type BrowserTabOpenedSource = z.infer<
  typeof browserTabOpenedSourceSchema
>;

const browserSessionsSnapshotFrameV24Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      sessions: z.array(browserSessionInfoV24Schema),
    })
    .strict(),
);

const browserSessionsSessionCreatedFrameV24Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sessionCreated"),
      ...textFrameFields,
      session: browserSessionInfoV24Schema,
    })
    .strict(),
);

const browserSessionsSessionUpdatedFrameV24Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sessionUpdated"),
      ...textFrameFields,
      session: browserSessionInfoV24Schema,
    })
    .strict(),
);

const browserSessionsSnapshotFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      sessions: z.array(browserSessionInfoV28Schema),
    })
    .strict(),
);

const browserSessionsSessionCreatedFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sessionCreated"),
      ...textFrameFields,
      session: browserSessionInfoV28Schema,
    })
    .strict(),
);

const browserSessionsSessionUpdatedFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sessionUpdated"),
      ...textFrameFields,
      session: browserSessionInfoV28Schema,
    })
    .strict(),
);

export const browserSessionsServerFrameV20Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserSessionsSnapshotFrameV24Schema,
    browserSessionsSessionCreatedFrameV24Schema,
    browserSessionsSessionUpdatedFrameV24Schema,
    z
      .object({
        kind: z.literal("sessionClosed"),
        ...textFrameFields,
        ...browserSessionReferenceFields,
        reason: browserSessionClosedReasonSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("tabOpened"),
        ...textFrameFields,
        ...browserSessionReferenceFields,
        tabId: z.string(),
        source: browserTabOpenedSourceSchema,
        /**
         * The tab whose page opened this one, when the runtime can name it;
         * `null` for an agent open, a `noopener` popup, or an opener already
         * gone. A `page` open is a gesture the reader made IN the opener, so a
         * surface deciding whether to follow the new tab asks where the opener
         * is on screen - which matters once the same device is watched from
         * more than one window, since this frame reaches all of them.
         */
        openerTabId: z.string().nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("actionAck"),
        ...requestFrameFields,
        ok: z.boolean(),
        reason: z.string().nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("openTabResult"),
        ...requestFrameFields,
        result: z.discriminatedUnion("ok", [
          z
            .object({
              ok: z.literal(true),
              ...browserOpenedTabSchema.shape,
            })
            .strict(),
          z
            .object({
              ok: z.literal(false),
              reason: z.string(),
            })
            .strict(),
        ]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("tabPreviewResult"),
        ...requestFrameFields,
        ...browserTabPreviewSchema.shape,
      })
      .strict(),
    z
      .object({
        // Answers one `primaryProfileCaptured`: the host has DURABLY stored (or
        // rejected) that jar. The desktop's quit flush waits on this rather than
        // on a socket write completing.
        kind: z.literal("primaryProfileCaptureAck"),
        ...requestFrameFields,
      })
      .strict(),
    browserCdpRequestFrameV20Schema,
    z
      .object({
        kind: z.literal("createElectronTab"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        // Navigation intent, not part of native provisioning readiness. Desktop
        // starts it only after the host accepts the provisioned incarnation.
        requestedUrl: z.string(),
        reason: electronTabCreateReasonSchema,
        // Which jar the guest gets. `isolated` picks a per-session in-memory
        // partition on the desktop and is never seeded, so the desktop cannot
        // infer it from `seedStorageState` being null.
        profile: browserSessionProfileKindSchema,
        seedStorageState: browserStorageStateSchema.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("electronTabAccepted"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
      })
      .strict(),
    z
      .object({
        // Close this registration's guest. A 2.3 desktop honours it even
        // with no birth on the receiving stream: it closes the guest at the
        // tab in that window when its registration matches. A guest born on
        // this stream starts closing on receipt, so a create for the tab
        // right behind the release births fresh.
        kind: z.literal("releaseElectronTab"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
      })
      .strict(),
    z
      .object({
        // Refreshes the host's durable primary-profile snapshot after a committed
        // Electron navigation. Headless activation reads that snapshot; it never
        // opens a second, opportunistic renderer request path during placement.
        kind: z.literal("capturePrimaryProfile"),
        ...requestFrameFields,
        // A STANDING request: capture nothing now, keep this `requestId`, and
        // use it on the one capture the host
        // cannot ask for - the flush the desktop pushes as it quits. Every
        // `primaryProfileCaptured` the host stores is thereby solicited: the
        // ordinary answer matches the outstanding request, the quit flush matches
        // the standing one, and anything else is acked and dropped. Issued once
        // per connection, at the point the host both knows the desktop holds the
        // master jar and can read the slice it speaks for.
        standing: z.boolean().default(false),
      })
      .strict(),
    z
      .object({
        // Store-key handshake. The host mints the per-user store key and asks
        // a JAR-AUTHORIZED desktop (one whose
        // `desktopIdentityAttest` this host enrolled) to wrap it with that
        // machine's OS keystore; the host keeps the raw bytes in memory only.
        kind: z.literal("storeKeyWrapRequest"),
        ...requestFrameFields,
        // A store key is 32 bytes and a wrapped blob a few hundred; the cap is
        // slack, not a size contract, and it exists so neither side can be made
        // to buffer or `safeStorage`-process an unbounded string.
        rawKey: z.base64().max(4096),
      })
      .strict(),
    z
      .object({
        // The blob some desktop wrapped earlier, handed back for `decryptString`.
        kind: z.literal("storeKeyUnwrapRequest"),
        ...requestFrameFields,
        wrappedKey: z.base64().max(4096),
      })
      .strict(),
    z
      .object({
        // "Prove you are a desktop this host hands the cookie jar to". Issued
        // once per connection, on receipt of `electronTabLifecycleReady`. The
        // nonce is 32 random bytes the host
        // holds on the challenged subscriber and deletes on the first answer, so
        // a captured signature replays onto nothing and a second connection's
        // answer never settles this one.
        kind: z.literal("desktopIdentityChallenge"),
        ...requestFrameFields,
        nonce: z.base64().max(64),
      })
      .strict(),
    z
      .object({
        // A sign-in this host witnessed inside a headless session, offered to
        // the desktops that hold the master jar. Emitted from headless capture
        // events only - never echoed back
        // from a desktop's own `primaryProfileDelta`, which is what terminates
        // the loop - and from primary-profile-backed sessions only, so ephemeral
        // ones stay isolated. Replayed for the host's headless-contributed
        // domains on every jar-authorized desktop attach, which is what lets the
        // path carry no watermark and no ack: the merge is idempotent, so
        // redundancy is free and a crash costs nothing. Sent to every
        // jar-authorized desktop of the user. No `userId`: the identity is the
        // stream's authenticated user.
        kind: z.literal("primaryProfileObserved"),
        ...textFrameFields,
        ...browserPrimaryProfileObservedSchema.shape,
      })
      .strict(),
    z
      .object({
        // This host has finished pruning everything the desktop's ledger named
        // through `revision` - the stored slice, the headless-contributed
        // markers, and the live headless contexts. Sent only to the desktop
        // whose digest it answers.
        //
        // It is the HAPPENS-BEFORE the carry-over path has no clock for. A host
        // that has acked revision N pruned everything through N before it sent
        // this, so every `primaryProfileObserved` it emits afterwards is a
        // post-prune capture; one emitted before the prune is exactly the frame
        // whose connection has not acked yet, and the desktop drops it on that
        // fact rather than on an estimate of flight time. Until a connection's
        // first ack, every observation for a ledger-covered domain drops.
        //
        // `revision` is the desktop's own counter, echoed back verbatim. This
        // host neither mints nor compares it - it is an opaque token here, which
        // is what keeps two machines' clocks out of the ordering.
        //
        // Shaped like the ledger's own `revision` (integer, non-negative) so a
        // malformed one is refused at the parse rather than stored. The desktop
        // additionally CLAMPS what it accepts to its own current revision: an
        // ack is an echo, so a host cannot advance a watermark past what it was
        // told, and an inflated one would otherwise disable the desktop's
        // no-resurrection gate permanently.
        //
        // This arm replaced `primaryProfileForgotten`, whose one-shot fan-out the
        // ledger absorbed. Do not reintroduce a second forget channel.
        kind: z.literal("primaryProfileForgetLedgerAck"),
        ...textFrameFields,
        revision: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        // Stream-only action burst; never persisted or replayed.
        kind: z.literal("burstStarted"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        burstId: z.string(),
        chatId: z.string(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("burstEnded"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        burstId: z.string(),
        outcome: browserBurstOutcomeSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("caption"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        burstId: z.string(),
        cellTitle: z.string(),
      })
      .strict(),
  ]),
);
/**
 * Additive 2.1 frames are emitted only to a negotiated 2.1 peer. The server
 * line of `@2.1` and `@2.2`, frozen: 2.2 changed only client frames.
 */
const browserSessionsViewportStateV28Schema = lazySchema(() =>
  browserViewportStateV28Schema.extend({
    kind: z.literal("viewportState"),
    ...textFrameFields,
  }),
);
const browserSessionsElectronViewportRequestV28Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("electronViewportRequest"),
      ...requestFrameFields,
      sessionId: z.string(),
      tabId: z.string(),
      registrationId: z.string(),
      revision: z.number().int().nonnegative(),
      intent: browserViewportIntentSchema,
      geometry: browserViewportGeometrySchema,
    })
    .strict(),
);
export const browserSessionsServerFrameV21Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsServerFrameV20Schema.options,
    browserSessionsViewportStateV28Schema,
    browserSessionsElectronViewportRequestV28Schema,
  ]),
);
export type BrowserSessionsServerFrameV21 = z.infer<
  typeof browserSessionsServerFrameV21Schema
>;

/**
 * Domain-separation tag for the desktop identity attestation. Versioned
 * so a future payload shape cannot be confused with this one, and product-tagged
 * so a signature minted here can never be replayed as any other Ed25519
 * signature the same key might one day produce.
 */
const DESKTOP_IDENTITY_ATTEST_DOMAIN = "traycer-desktop-identity-attest-v1";

/**
 * The exact bytes `desktopIdentityAttest.signature` commits to.
 *
 * Deterministic by construction - fixed key order, string leaves only - so the
 * desktop that signs and the host that verifies serialise identical bytes with
 * no canonical-JSON dependency. Exported from the contract itself so the two
 * sides cannot drift.
 *
 * `hostId` is committed so a signature produced for one host cannot be relayed
 * into another host's challenge by a hostile host or relay. `publicKey` is
 * committed so the key cannot be swapped under a captured signature. No
 * `userId`: identity comes from the stream's authenticated owner, and an
 * account id must not be added to a value that travels and gets logged.
 */
export function canonicalDesktopIdentityAttestBytes(input: {
  readonly hostId: string;
  /** The challenge nonce, base64, exactly as it came off the wire. */
  readonly nonce: string;
  /** Ed25519 SPKI DER, base64, exactly as it goes onto the wire. */
  readonly publicKey: string;
}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      domain: DESKTOP_IDENTITY_ATTEST_DOMAIN,
      hostId: input.hostId,
      nonce: input.nonce,
      publicKey: input.publicKey,
    }),
  );
}

/** The bytes both keys sign when binding an ML-DSA identity to the desktop. */
export function canonicalHybridDesktopIdentityAttestBytes(input: {
  readonly hostId: string;
  readonly nonce: string;
  readonly publicKey: string;
  readonly mlDsaPublicKey: string;
}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      domain: "traycer-desktop-identity-attest-v2",
      hostId: input.hostId,
      nonce: input.nonce,
      publicKey: input.publicKey,
      mlDsaPublicKey: input.mlDsaPublicKey,
    }),
  );
}

const browserCdpResultFrameV20Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpResult"),
      ...requestFrameFields,
      result: browserCdpResultV20Schema,
    })
    .strict(),
);

const electronTabStateFields = {
  kind: z.literal("electronTabState"),
  ...textFrameFields,
  registrationId: z.string(),
  sessionId: z.string(),
  tabId: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  status: browserSessionStatusSchema,
  viewed: z.boolean(),
};

const electronTabStateFrameV20Schema = lazySchema(() =>
  z.object(electronTabStateFields).strict(),
);

const electronTabStateFrameSchema = lazySchema(() =>
  z
    .object({
      ...electronTabStateFields,
      // True only on the report of a main-frame, cross-document commit whose
      // navigation started within a second of the person's own local
      // activation input on this guest (a press, a key, or the tile's own
      // address bar, reload, back or forward). Never for input a viewer or an
      // agent dispatched. 2.3 only: a 2.2 or older peer is sent the frame
      // without it, and a desktop that predates it parses as false.
      userActivated: z.boolean().default(false),
    })
    .strict(),
);

/**
 * Unsolicited: the client's persistent `primary` jar reported cookie changes
 * for one registrable domain and coalesced them into a window (keychain
 * refactor ticket 06). There is no request to answer and no `userId` - the
 * identity is the stream's authenticated user, and the host hears the frame
 * only from a JAR-AUTHORIZED subscriber: one that answered
 * `desktopIdentityChallenge` with a signature this host has enrolled
 * (browser-security-hardening H09). Lifecycle election is a different
 * question and gates nothing here. Frozen 2.0-2.6 shape; 2.7 adds the value
 * digest to each removed key.
 */
const browserSessionsPrimaryProfileDeltaFrameV26Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("primaryProfileDelta"),
      ...textFrameFields,
      ...browserPrimaryProfileDeltaV26Schema.shape,
    })
    .strict(),
);

/**
 * The answer to a `capturePrimaryProfile` this host issued. No `userId` - the
 * identity is the stream's authenticated user; the frame is matched to an
 * in-flight (or standing) request BY `requestId` AND subscriber id, so it is
 * heard only from the connection that was asked. Lifecycle election gates
 * nothing here. Frozen 2.0-2.13 shape; 2.14 names a login import's sites.
 */
const browserSessionsPrimaryProfileCapturedFrameV20Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("primaryProfileCaptured"),
      ...requestFrameFields,
      storageState: browserStorageStateSchema.nullable(),
      status: z.enum(["captured", "unavailable", "failed"]),
      reason: z.string().nullable(),
    })
    .strict(),
);

export const browserSessionsClientFrameV20Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("openTab"),
        ...requestFrameFields,
        sessionId: z.string().nullable(),
        url: z.string(),
      })
      .strict(),
    z
      .object({
        // Tab-scoped close for the browser sidebar; closing the final tab also
        // closes its session.
        kind: z.literal("closeTab"),
        ...requestFrameFields,
        ...browserSessionReferenceFields,
        tabId: z.string(),
      })
      .strict(),
    z
      .object({
        // Snapshot-only preview of one tab, for a chat pinned to ANOTHER host
        // that can never drive it. No `sessionId`: the tab
        // is resolved by the owning host inside this stream's scope, which is
        // the only authorization there is.
        kind: z.literal("captureTabPreview"),
        ...requestFrameFields,
        tabId: z.string(),
      })
      .strict(),
    z
      .object({
        // "Attach this tab on MY route": the electron-capable tile asking that a
        // dormant or unbound tab be woken into the window that asked, rather
        // than into whichever window the scope's default route happens to be.
        //
        // No `sessionId` - the tab is resolved inside this stream's scope, the
        // same way `captureTabPreview` is. Answered with the existing
        // `actionAck`; a rejection (the tab is bound in another window, the
        // session is closing) is an ordinary answer with a reason, not an
        // error, because the sender's fallback is to render what it renders
        // today and the screencast path is what actually wakes the tab.
        kind: z.literal("attachTab"),
        ...requestFrameFields,
        tabId: z.string(),
      })
      .strict(),
    z
      .object({
        // "Show this tab HERE": the electron-capable tile asking that a tab
        // currently bound in another window of the same desktop be moved into
        // the window that asked, page state intact. A distinct kind rather than
        // a flag on `attachTab`, because the tile sends `attachTab` on every
        // activation and that frame must stay reject-never-relocate by
        // construction; only this one may displace a live guest.
        //
        // Resolved inside this stream's scope like `attachTab`, answered with
        // the same `actionAck`. Every rejection (an agent is driving the tab,
        // a birth is in flight, the session is closing) is an ordinary answer
        // whose reason the sender shows and then puts its button back.
        kind: z.literal("moveTab"),
        ...requestFrameFields,
        tabId: z.string(),
      })
      .strict(),
    browserCdpResultFrameV20Schema,
    z
      .object({
        // One settlement for one host-minted birth. Receipt means only that the
        // native guest exists, its durable identity is installed, and CDP can be
        // routed through this subscriber. Navigation and presentation begin only
        // after `electronTabAccepted` commits ownership.
        kind: z.literal("electronTabProvisioned"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("electronTabCreateFailed"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        code: electronTabCreateFailureCodeSchema,
        message: z.string(),
      })
      .strict(),
    z
      .object({
        // The subscriber has the complete native tab lifecycle, CDP, and profile
        // capture seam. The desktop preload exposes this as one capability.
        kind: z.literal("electronTabLifecycleReady"),
        ...textFrameFields,
        // The GUI's declared co-located hostId. Null means "I have a native
        // browserView but I am not co-located with any host I can name". The
        // host compares this against its own id and must never elect a
        // subscriber whose declared id differs as Electron lifecycle owner:
        // Electron placement is a same-machine optimization, and this field is
        // the sole locality signal it is gated on.
        coLocatedHostId: z.string().nullable(),
        // The desktop window this stream belongs to, or null off Electron.
        //
        // Native routes are elected per scope AND window: a scope holds one
        // route per window rather than a single route with the other windows
        // standing by, so a user-initiated open or `attachTab` lands in the
        // window that asked. This is the window the host names a route by, and
        // it is what comes back on `BrowserTabInfo.boundWindowId` as the route
        // holding a tab's binding - which is how a tile in the other window
        // renders "open in your other window" from a fact instead of from how
        // long a binding has taken to arrive.
        //
        // `.default(null)` for an older GUI, and null is not a missing value
        // here: every null-window subscriber shares ONE route bucket, which is
        // exactly the single-route behavior that predates per-window election.
        //
        // This field existed before, and was removed in #1667 once its last
        // reader (the same-window lifecycle hand-over, now done through
        // `detachBrowserSessionsSubscriber`) was retired. Per-window route
        // election is a NEW reader, decided after that removal, and the window
        // a stream belongs to has to travel again for it: main holds that fact
        // for its own bookkeeping, but the host is the one electing routes.
        desktopWindowId: z.string().nullable().default(null),
      })
      .strict(),
    electronTabStateFrameV20Schema,
    browserSessionsPrimaryProfileCapturedFrameV20Schema,
    browserSessionsPrimaryProfileDeltaFrameV26Schema,
    z
      .object({
        // The desktop's answer to `desktopIdentityChallenge`
        // (browser-security-hardening H09): an Ed25519 signature over
        // {@link canonicalDesktopIdentityAttestBytes}, made in the desktop's
        // MAIN process with a key `safeStorage` holds. It is the whole basis of
        // jar authorization - it replaced the `storeKeyOffer` frame, which was a
        // declaration with nothing behind it. No `userId`: the identity is the
        // stream's authenticated user, and the signed bytes commit to the hostId
        // instead, so a signature cannot be relayed into another host's
        // challenge.
        kind: z.literal("desktopIdentityAttest"),
        // Echoes the challenge's `requestId`.
        ...requestFrameFields,
        // Ed25519 SPKI DER.
        publicKey: z.base64().max(128),
        // Which keystore on this machine holds the private half. A slot label
        // only - it is deliberately OUTSIDE the signature, because it is used
        // only to replace an entry during a `local-ws` enrollment, and that lane
        // already requires a socket on the host's own machine.
        keystoreId: z.string().max(64),
        signature: z.base64().max(128),
        // Whether this desktop's keystore can actually hold the host's store
        // key. A machine whose OS keystore cannot encrypt (Linux with no secret
        // service) still mints a durable keypair and attests, so it keeps native
        // tab placement, and declares `false` so the host never hands it a jar it
        // could not protect. Client-declared, and safe as one: it can only
        // downgrade the declarer. REQUIRED rather than defaulted - a desktop
        // that does not answer it is one whose keystore story this host has no
        // reason to guess at.
        jarEligible: z.boolean(),
      })
      .strict(),
    z
      .object({
        // `safeStorage.encryptString(rawKey)` for the `requestId` the host sent.
        kind: z.literal("storeKeyWrapped"),
        ...requestFrameFields,
        wrappedKey: z.base64().max(4096),
      })
      .strict(),
    z
      .object({
        // `safeStorage.decryptString(wrappedKey)`. `null` means this desktop
        // cannot open the blob (keystore item ACL changed, different machine);
        // the host then stays sealed and never re-mints over a live blob.
        kind: z.literal("storeKeyUnwrapped"),
        ...requestFrameFields,
        rawKey: z.base64().max(4096).nullable(),
      })
      .strict(),
    z
      .object({
        // "Clear" on one row of Settings > Browser > Sites with saved logins.
        // Unsolicited and unacknowledged: the host tombstones that registrable
        // domain in the user's slice and evicts it from its own live headless
        // contexts. It fans NOTHING back: the host->desktop removal frame was
        // retired, which left the desktop's write channel add-only. No
        // `userId` - the identity is the stream's authenticated
        // user, and the host hears the frame only from a JAR-AUTHORIZED
        // subscriber - see `primaryProfileDelta`. Lifecycle election gates
        // nothing here.
        kind: z.literal("clearSite"),
        ...textFrameFields,
        domain: z.string(),
      })
      .strict(),
    z
      .object({
        // "Forget all browser logins". Unsolicited and unacknowledged: the host
        // answers by shredding this user's key and slice. It fans NOTHING back
        // - the desktop that asked clears its own partition itself and records
        // the forget in its ledger, and the hosts that were not connected to
        // hear this frame learn it from that ledger instead. No `userId`
        // - the identity is the stream's authenticated user, and the host hears
        // the frame only from a JAR-AUTHORIZED subscriber - see
        // `primaryProfileDelta`. Lifecycle election gates nothing here.
        kind: z.literal("forgetLogins"),
        ...textFrameFields,
      })
      .strict(),
    z
      .object({
        // The desktop's forget ledger, pushed on every forget action and once
        // at attach BEFORE any observed replay - so
        // a host can never re-offer, in the replay, a login the user forgot while
        // that host was disconnected. Answered with
        // `primaryProfileForgetLedgerAck` once the prune has finished, which is
        // what orders the desktop's applier against this host's observations;
        // re-sending it is always safe, because the prune is idempotent.
        // Supersedes the `primaryProfileForgotten` fan-out, which is gone. No
        // `userId` - the identity is the stream's authenticated user, and the
        // host hears the frame only from a JAR-AUTHORIZED subscriber - see
        // `primaryProfileDelta`. Lifecycle election gates nothing here.
        kind: z.literal("primaryProfileForgetLedger"),
        ...textFrameFields,
        ...browserForgetLedgerSchema.shape,
      })
      .strict(),
  ]),
);
const browserSessionsReportViewportV28Schema = lazySchema(() =>
  browserViewportGeometrySchema.extend({
    kind: z.literal("reportViewport"),
    ...textFrameFields,
    sessionId: z.string(),
    tabId: z.string(),
    viewerId: z.string().min(1).max(128),
    claim: z.boolean(),
  }),
);
const browserSessionsElectronViewportResultV21Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("electronViewportResult"),
      ...requestFrameFields,
      sessionId: z.string(),
      tabId: z.string(),
      registrationId: z.string(),
      revision: z.number().int().nonnegative(),
      result: z.discriminatedUnion("ok", [
        z
          .object({
            ok: z.literal(true),
            applied: browserViewportGeometrySchema,
          })
          .strict(),
        z
          .object({ ok: z.literal(false), message: z.string().max(2048) })
          .strict(),
      ]),
    })
    .strict(),
);
export const browserSessionsClientFrameV21Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV20Schema.options,
    z
      .object({
        kind: z.literal("setViewport"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        intent: browserViewportIntentSchema,
      })
      .strict(),
    browserSessionsReportViewportV28Schema,
    browserSessionsElectronViewportResultV21Schema,
  ]),
);
/**
 * Automatic preparation may place new/dormant tabs, but must not turn arrival
 * of a route into relocation of an unrelated live headless tab. Frozen
 * 2.2-2.13 shape; 2.14 lets an app with no host of its own send it.
 */
const browserSessionsLifecycleReadyOnDemandFrameV22Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("electronTabLifecycleReadyOnDemand"),
      ...textFrameFields,
      coLocatedHostId: z.string(),
      desktopWindowId: z.string(),
    })
    .strict(),
);

/** The client line of `@2.2`, frozen. */
export const browserSessionsClientFrameV22Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV21Schema.options,
    z
      .object({ kind: z.literal("requestSnapshot"), ...textFrameFields })
      .strict(),
    browserSessionsLifecycleReadyOnDemandFrameV22Schema,
  ]),
);
export type BrowserSessionsClientFrameV22 = z.infer<
  typeof browserSessionsClientFrameV22Schema
>;

/**
 * The options of a frozen frame union without the arms a later minor replaces.
 * By identity, not by kind: a replaced arm is the very schema the frozen union
 * holds, and nothing else in it can be that object.
 */
function withoutArms<Arm, Replaced extends Arm>(
  arms: readonly Arm[],
  replaced: readonly Replaced[],
): Exclude<Arm, Replaced>[] {
  return arms.filter(
    (arm): arm is Exclude<Arm, Replaced> =>
      !replaced.some((candidate) => candidate === arm),
  );
}

// --- browser.sessions@2.3: native capture, history navigation, dialogs ------
//
// Everything below reaches a peer only at a negotiated 2.3. The 2.2 lines above
// are frozen, and a 2.2 peer's strict schemas reject every addition: a new
// frame kind or a 2.3 CDP command. No frame 2.2 already spoke changes shape -
// a widened arm would put its new keys on every existing sender's frame - so a
// sender wraps its send path in `projectBrowserSessions{Server,Client}FrameToV22`
// for a peer below 2.3, and that only ever withholds a 2.3 addition.

/**
 * The largest JPEG one `nativeCapture.open` frame may carry. The producer
 * re-encodes, then drops, a frame over it; the host refuses the stream on one.
 */
export const NATIVE_CAPTURE_MAX_FRAME_BYTES = 2_097_152;

/**
 * Bounds on a reported dialog's page-supplied text. The desktop truncates to
 * them before sending: an over-long field would fail the strict parse, and a
 * dropped frame is a dialog nobody can answer.
 */
export const BROWSER_DIALOG_MESSAGE_MAX_CHARS = 16_384;
export const BROWSER_DIALOG_URL_MAX_CHARS = 8_192;

/**
 * What a desktop can capture: declared per route by
 * `nativeCaptureRouteCapability` (placement asks whether a route can stream)
 * and per binding by `nativeCaptureBindingCapability` (capture starts only on a
 * binding that declared it). When the two disagree, the binding's declaration
 * is the one that counts. A desktop that declares neither captures nothing.
 */
export const nativeCaptureCapabilitySchema = lazySchema(() =>
  z
    .object({
      formats: z.array(z.enum(["jpeg"])).min(1),
      maxFrameBytes: z
        .number()
        .int()
        .positive()
        .max(NATIVE_CAPTURE_MAX_FRAME_BYTES),
    })
    .strict(),
);
export type NativeCaptureCapability = z.infer<
  typeof nativeCaptureCapabilitySchema
>;

/** One native binding: the durable tab and the exact incarnation holding it. */
const nativeBindingFields = {
  sessionId: lazySchema(() => z.string()),
  tabId: lazySchema(() => z.string()),
  registrationId: lazySchema(() => z.string()),
} as const;

/**
 * Host-minted, from one counter per host that is never reused, so a frame or
 * stream naming an older capture of the same binding is refused by value.
 */
const captureGenerationSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

/** Encoder bounds for one capture; a `configure` on the capture stream replaces them. */
export const nativeCaptureParamsSchema = lazySchema(() =>
  z
    .object({
      quality: z.number().int().min(1).max(100),
      maxFramesPerSecond: z.number().int().min(1).max(60),
      /** Device-pixel bound on the encoded JPEG. */
      maxWidth: z.number().int().positive().max(BROWSER_VIEWPORT_MAX_EDGE),
      maxHeight: z.number().int().positive().max(BROWSER_VIEWPORT_MAX_EDGE),
    })
    .strict(),
);
export type NativeCaptureParams = z.infer<typeof nativeCaptureParamsSchema>;

/** Desktop-minted, unique within its registration. */
const browserDialogIdSchema = lazySchema(() => z.string().min(1).max(128));

const browserDialogTypeSchema = lazySchema(() =>
  z.enum(["alert", "beforeunload", "confirm", "prompt"]),
);

/**
 * Why a producer stopped without being asked to. A closed enum on purpose: the
 * host counts these as bounded outcome codes. A suspend, or a dialog only the
 * desktop can answer, is not a stop; it is `drawState: "blocked"` on the
 * capture stream.
 */
export const nativeCaptureStoppedReasonSchema = lazySchema(() =>
  z.enum(["stopped", "guest_gone", "source_unavailable", "capture_failed"]),
);
export type NativeCaptureStoppedReason = z.infer<
  typeof nativeCaptureStoppedReasonSchema
>;

/** Who settled a dialog; `page` is gone unanswered (navigation, guest destroyed). Closed, for counters. */
export const browserDialogAnsweredBySchema = lazySchema(() =>
  z.enum(["desktop", "host", "page"]),
);
export type BrowserDialogAnsweredBy = z.infer<
  typeof browserDialogAnsweredBySchema
>;

const browserCdpResultFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("cdpResult"),
      ...requestFrameFields,
      result: browserCdpResultV23Schema,
    })
    .strict(),
);

const browserSessionsServerFrameV23Arms = [
  lazySchema(() =>
    z
      .object({
        // Start one capture of one binding. The desktop answers by opening
        // `nativeCapture.open` with this exact fence and token, or with
        // `nativeCaptureStopped` when it cannot.
        kind: z.literal("startNativeCapture"),
        ...textFrameFields,
        ...nativeBindingFields,
        captureGeneration: captureGenerationSchema,
        // Presented on the capture stream's open request. Minted per start, so
        // the stream is tied to the attested subscriber that received it.
        captureToken: z.string().min(16).max(256),
        format: z.literal("jpeg"),
        ...nativeCaptureParamsSchema.shape,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // The desktop closes that generation's capture stream. Answered by
        // nothing else: a stop is not echoed as `nativeCaptureStopped`.
        kind: z.literal("stopNativeCapture"),
        ...textFrameFields,
        ...nativeBindingFields,
        captureGeneration: captureGenerationSchema,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // A route's input faulted: a command on it went unanswered past the
        // host's fault guard. The desktop detaches and reattaches that guest's
        // debugger, which drops input not yet forwarded to the renderer, and
        // keeps the page, the binding and the capture. A registration that is
        // no longer the tab's is ignored; every `cdpRequest` after it waits for
        // the reattach. Answered by nothing.
        kind: z.literal("resetNativeInput"),
        ...textFrameFields,
        ...nativeBindingFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Close this window's guest for the tab, whichever registration it
        // has, unless the guest was born or restored on this connection. Sent
        // only to a route that sent `nativeGuestReleaseRouteCapability`, once
        // the tab's page no longer lives in this window's guest (headless, or
        // the tab closed). Always sent ahead of any create for the tab on
        // this stream. A guest the host can name gets `releaseElectronTab`
        // instead, which a 2.3 desktop honours with no birth on the stream.
        kind: z.literal("releaseStaleElectronGuest"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // The host's verdict on one reported dialog: sent promptly for every
        // `electronDialogOpened`, and again with `desktop` when the remote
        // owner disconnects, expires or is taken over. The desktop presents the
        // dialog only while the owner is `desktop`, and never auto-dismisses.
        kind: z.literal("electronDialogOwner"),
        ...textFrameFields,
        ...nativeBindingFields,
        dialogId: browserDialogIdSchema,
        owner: z.enum(["desktop", "remote"]),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // The remote owner's answer. The desktop drops it when `dialogId` is no
        // longer the open dialog, so a late answer never settles a newer one.
        kind: z.literal("answerElectronDialog"),
        ...textFrameFields,
        ...nativeBindingFields,
        dialogId: browserDialogIdSchema,
        accept: z.boolean(),
        promptText: z.string().max(BROWSER_DIALOG_MESSAGE_MAX_CHARS).nullable(),
      })
      .strict(),
  ),
] as const;

/** The server line of `@2.3`, frozen. */
export const browserSessionsServerFrameV23Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpRequestFrameSchema,
    ...withoutArms(browserSessionsServerFrameV21Schema.options, [
      browserCdpRequestFrameV20Schema,
    ]),
    ...browserSessionsServerFrameV23Arms,
  ]),
);
export type BrowserSessionsServerFrameV23 = z.infer<
  typeof browserSessionsServerFrameV23Schema
>;

const browserSessionsClientFrameV23Arms = [
  lazySchema(() =>
    z
      .object({
        // The loopback port of this desktop's DevTools server, which serves
        // unauthenticated CDP. Sent on every connection while the process has
        // one, and never otherwise. The host refuses that port as one of its
        // own control ports - to the phone's loopback tunnel and to port
        // forwards alike - until the HOST restarts, never clearing it on a
        // disconnect: the server lives for the desktop process, which outlives
        // any one subscription, so no report can say it has closed. A stale
        // entry costs one refused ephemeral port.
        kind: z.literal("desktopDevToolsPort"),
        ...textFrameFields,
        port: z.number().int().min(1).max(65_535),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // This subscriber's route can stream its desktop-app tabs. Sent right
        // after `electronTabLifecycleReady` / `...OnDemand`, and read by
        // placement only.
        kind: z.literal("nativeCaptureRouteCapability"),
        ...textFrameFields,
        nativeCapture: nativeCaptureCapabilitySchema,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // This route takes `releaseStaleElectronGuest`. Sent right after
        // `electronTabLifecycleReady` / `...OnDemand`, so ahead of the
        // identity attest, where the host registers the route.
        kind: z.literal("nativeGuestReleaseRouteCapability"),
        ...textFrameFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // This binding can be captured. Sent right after its
        // `electronTabProvisioned`; the host may read it before or after it
        // commits the binding, and starts a capture on no binding without it.
        kind: z.literal("nativeCaptureBindingCapability"),
        ...textFrameFields,
        ...nativeBindingFields,
        nativeCapture: nativeCaptureCapabilitySchema,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // The producer stopped on its own, or could not start the generation
        // a `startNativeCapture` named.
        kind: z.literal("nativeCaptureStopped"),
        ...textFrameFields,
        ...nativeBindingFields,
        captureGeneration: captureGenerationSchema,
        reason: nativeCaptureStoppedReasonSchema,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // A deliberate pointer-down, key or wheel on the desktop tile, read in
        // main from the guest. The host takes person-control and Fit back to
        // the desktop and revokes the remote arm.
        kind: z.literal("electronTabTakeover"),
        ...textFrameFields,
        ...nativeBindingFields,
        trigger: z.enum(["pointer", "keyboard", "wheel"]),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // A JavaScript dialog opened in a binding that is being captured. The
        // desktop holds its own presentation until `electronDialogOwner`.
        kind: z.literal("electronDialogOpened"),
        ...textFrameFields,
        ...nativeBindingFields,
        dialogId: browserDialogIdSchema,
        type: browserDialogTypeSchema,
        message: z.string().max(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
        defaultPrompt: z.string().max(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
        // Never logged and never in telemetry, host-side.
        url: z.string().max(BROWSER_DIALOG_URL_MAX_CHARS),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Every settlement of a reported dialog, whoever answered it.
        kind: z.literal("electronDialogClosed"),
        ...textFrameFields,
        ...nativeBindingFields,
        dialogId: browserDialogIdSchema,
        accepted: z.boolean(),
        answeredBy: browserDialogAnsweredBySchema,
      })
      .strict(),
  ),
] as const;

/** The client line of `@2.3`, frozen. */
export const browserSessionsClientFrameV23Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpResultFrameSchema,
    electronTabStateFrameSchema,
    ...withoutArms(browserSessionsClientFrameV22Schema.options, [
      browserCdpResultFrameV20Schema,
      electronTabStateFrameV20Schema,
    ]),
    ...browserSessionsClientFrameV23Arms,
  ]),
);
export type BrowserSessionsClientFrameV23 = z.infer<
  typeof browserSessionsClientFrameV23Schema
>;

// --- browser.sessions@2.4: jar-free remote desktop placement ----------------

export const REMOTE_DESKTOP_LABEL_MAX_CHARS = 120;

export const remoteDesktopRefusalReasonSchema = lazySchema(() =>
  z.enum(["host_disallows_remote_runtime", "not_owner_scope"]),
);
export type RemoteDesktopRefusalReason = z.infer<
  typeof remoteDesktopRefusalReasonSchema
>;

export const remoteNativePlacementOutcomeSchema = lazySchema(() =>
  z.enum([
    "placed",
    "not_accepted",
    "route_gone",
    "session_not_native",
    "failed",
  ]),
);
export type RemoteNativePlacementOutcome = z.infer<
  typeof remoteNativePlacementOutcomeSchema
>;

const browserSessionsServerFrameV24Arms = [
  lazySchema(() =>
    z
      .object({
        // Answer to `remoteDesktopLifecycleReady`: accepted as a jar-free
        // remote route for this scope, or refused with why.
        kind: z.literal("remoteDesktopLifecycleAcceptance"),
        ...textFrameFields,
        desktopWindowId: z.string().min(1),
        accepted: z.boolean(),
        refusalReason: remoteDesktopRefusalReasonSchema.nullable(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Answer to `openTabOnWindow`: placed on the asking window, or not
        // placed with the outcome kind and human-readable reason.
        kind: z.literal("openTabOnWindowResult"),
        ...requestFrameFields,
        result: z.discriminatedUnion("ok", [
          z
            .object({
              ok: z.literal(true),
              ...browserOpenedTabSchema.shape,
              placement: z.literal("placed"),
            })
            .strict(),
          z
            .object({
              ok: z.literal(false),
              placement: z.enum([
                "not_accepted",
                "route_gone",
                "session_not_native",
                "failed",
              ]),
              reason: z.string(),
            })
            .strict(),
        ]),
      })
      .strict(),
  ),
] as const;

/** The server line of `@2.4`, frozen. */
export const browserSessionsServerFrameV24Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsServerFrameV23Schema.options,
    ...browserSessionsServerFrameV24Arms,
  ]),
);
export type BrowserSessionsServerFrameV24 = z.infer<
  typeof browserSessionsServerFrameV24Schema
>;

const browserSessionsClientFrameV24Arms = [
  lazySchema(() =>
    z
      .object({
        // Main-only readiness for a remote desktop window that holds no local
        // host attestation here (e.g. a Mac running only the desktop app).
        kind: z.literal("remoteDesktopLifecycleReady"),
        ...textFrameFields,
        desktopWindowId: z.string().min(1),
        deviceLabel: z.string().max(REMOTE_DESKTOP_LABEL_MAX_CHARS).nullable(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Explicit native demand from the tile/picker to open or wake a tab on
        // the asking desktop window rather than falling back to headless.
        kind: z.literal("openTabOnWindow"),
        ...requestFrameFields,
        sessionId: z.string().nullable(),
        tabId: z.string().min(1).nullable(),
        url: z.string(),
        desktopWindowId: z.string().min(1),
      })
      .strict(),
  ),
] as const;

/** The client line of `@2.4`, frozen. */
export const browserSessionsClientFrameV24Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV23Schema.options,
    ...browserSessionsClientFrameV24Arms,
  ]),
);
export type BrowserSessionsClientFrameV24 = z.infer<
  typeof browserSessionsClientFrameV24Schema
>;

// --- browser.sessions@2.5: reopenTabHere + nativePlacement ------------------

export const browserReopenTabHereRefusalReasonSchema = lazySchema(() =>
  z.enum(["not_owner", "tab_not_found", "agent_busy_timeout", "no_runtime"]),
);
export type BrowserReopenTabHereRefusalReason = z.infer<
  typeof browserReopenTabHereRefusalReasonSchema
>;

const browserSessionsServerFrameV25Arms = [
  lazySchema(() =>
    z
      .object({
        kind: z.literal("reopenTabHereResult"),
        ...requestFrameFields,
        result: z.discriminatedUnion("ok", [
          z
            .object({
              ok: z.literal(true),
              sessionId: z.string(),
              tabId: z.string(),
              runtimeKind: z.enum(["headless", "electron"]),
              alreadyReachable: z.boolean(),
            })
            .strict(),
          z
            .object({
              ok: z.literal(false),
              reason: browserReopenTabHereRefusalReasonSchema,
            })
            .strict(),
        ]),
      })
      .strict(),
  ),
] as const;

/** The server line of `@2.5`, frozen. */
export const browserSessionsServerFrameV25Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserSessionsSnapshotFrameSchema,
    browserSessionsSessionCreatedFrameSchema,
    browserSessionsSessionUpdatedFrameSchema,
    ...withoutArms(browserSessionsServerFrameV24Schema.options, [
      browserSessionsSnapshotFrameV24Schema,
      browserSessionsSessionCreatedFrameV24Schema,
      browserSessionsSessionUpdatedFrameV24Schema,
    ]),
    ...browserSessionsServerFrameV25Arms,
  ]),
);
export type BrowserSessionsServerFrameV25 = z.infer<
  typeof browserSessionsServerFrameV25Schema
>;

// --- browser.sessions@2.6 server line: remote-partition forget answer -----

const browserSessionsServerFrameV26Arms = [
  lazySchema(() =>
    z
      .object({
        // Answers a `forgetRemotePartitionCookies` once this home's slice for
        // the account holds that forget, applied now or already. `forgottenAt`
        // is the value the desktop sent, unchanged: the desktop keeps the
        // forget pending, and sends it again on every attach, until the answer
        // naming it arrives.
        kind: z.literal("remotePartitionForgetApplied"),
        ...textFrameFields,
        ...browserForgetRemotePartitionCookiesV26Schema.shape,
      })
      .strict(),
  ),
] as const;

/** The frozen `browser.sessions` server line `@2.6`. */
export const browserSessionsServerFrameV26Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsServerFrameV25Schema.options,
    ...browserSessionsServerFrameV26Arms,
  ]),
);
export type BrowserSessionsServerFrameV26 = z.infer<
  typeof browserSessionsServerFrameV26Schema
>;

// --- browser.sessions@2.7 server line: removal answers --------------------

const browserSessionsServerFrameV27Arms = [
  lazySchema(() =>
    z
      .object({
        // Answers a `remotePartitionCookiesDelta` that named its removals,
        // once this home's slice durably holds, for each key it removed, that
        // removal or a newer write of the key. `removalId` is the desktop's,
        // unchanged. Sent on every live connection of the account: a desktop
        // holding no such id ignores it.
        kind: z.literal("remotePartitionRemovalApplied"),
        ...textFrameFields,
        removalId: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Answers a `primaryProfileDelta` that named its removals, once this
        // home has applied them to its store: durably, or by replay when the
        // store is sealed. `removalId` is the desktop's, unchanged. Sent on
        // every live connection of the account: a desktop holding no such id
        // ignores it.
        kind: z.literal("primaryProfileRemovalApplied"),
        ...textFrameFields,
        removalId: z.string(),
      })
      .strict(),
  ),
] as const;

/** The frozen `browser.sessions` server line, `@2.7`. */
export const browserSessionsServerFrameV27Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsServerFrameV26Schema.options,
    ...browserSessionsServerFrameV27Arms,
  ]),
);

export type BrowserSessionsServerFrameV27 = z.infer<
  typeof browserSessionsServerFrameV27Schema
>;

/**
 * On 2.8 the host sends the hybrid challenge, and the desktop ignores the
 * classical challenge. On a 2.8 stream the host rejects classical attestations.
 * Once a
 * desktop's classical key has a hybrid pin, the host must reject its classical
 * attestation on every version, including @1.
 */
export const browserSessionsServerFrameV28Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsServerFrameV27Schema.options,
    z
      .object({
        kind: z.literal("desktopIdentityHybridChallenge"),
        ...requestFrameFields,
        nonce: z.base64().max(64),
      })
      .strict(),
  ]),
);

const browserSessionsClientFrameV25Arms = [
  lazySchema(() =>
    z
      .object({
        // Explicit "Continue here" / "Continue on phone": suspend a session
        // drawn on another device and reopen the tab where the asking subscriber
        // can reach it, with no demotion debt.
        kind: z.literal("reopenTabHere"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        targetWindowId: z.string().nullable(),
      })
      .strict(),
  ),
] as const;

/** The client line of `@2.5`, frozen. */
export const browserSessionsClientFrameV25Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV24Schema.options,
    ...browserSessionsClientFrameV25Arms,
  ]),
);
export type BrowserSessionsClientFrameV25 = z.infer<
  typeof browserSessionsClientFrameV25Schema
>;

// --- browser.sessions@2.6: remote-partition sign-in write-back ------------

/**
 * Why the desktop closed a guest it reports with `electronTabGuestClosed`:
 * `replaced` when the jar the guest lived in was switched or wiped and the
 * person still wants the tab where it was, `closedHere` when it was closed for
 * good on that route because the task is no longer editable in that window.
 */
export const electronTabGuestClosedReasonSchema = lazySchema(() =>
  z.enum(["replaced", "closedHere"]),
);
export type ElectronTabGuestClosedReason = z.infer<
  typeof electronTabGuestClosedReasonSchema
>;

/**
 * Per-domain gains, updates, and witnessed removals (including session
 * cookies) from a remote desktop partition holding a primary tab. Frozen 2.6
 * shape; 2.7 adds the value digest to each removed key.
 */
const browserSessionsRemotePartitionCookiesDeltaFrameV26Schema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("remotePartitionCookiesDelta"),
        ...textFrameFields,
        ...browserRemotePartitionCookiesDeltaV26Schema.shape,
      })
      .strict(),
);

/**
 * Clears this account's remote-partition slice on this home without touching
 * the store key or main-jar copy. Frozen 2.6 shape; 2.7 names the desktop.
 */
const browserSessionsForgetRemotePartitionCookiesFrameV26Schema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("forgetRemotePartitionCookies"),
        ...textFrameFields,
        ...browserForgetRemotePartitionCookiesV26Schema.shape,
      })
      .strict(),
);

const browserSessionsClientFrameV26Arms = [
  lazySchema(() =>
    z
      .object({
        // Whole remote partition sent once at attach by a remote desktop window.
        kind: z.literal("remotePartitionCookiesSnapshot"),
        ...textFrameFields,
        ...browserRemotePartitionCookiesSnapshotSchema.shape,
      })
      .strict(),
  ),
  browserSessionsRemotePartitionCookiesDeltaFrameV26Schema,
  browserSessionsForgetRemotePartitionCookiesFrameV26Schema,
  lazySchema(() =>
    z
      .object({
        // Answers a host-requested `releaseElectronTab` on a remote desktop
        // route once the release has settled: every write-back the released
        // tab's remote partition owed was sent on this connection before this
        // frame. A page the home reopens in that tab's place is seeded after
        // it ("Continue on phone").
        kind: z.literal("remotePartitionReleaseFlushed"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // The desktop destroyed this guest itself while the route holding its
        // binding stays up. For a guest destroyed before its
        // `electronTabAccepted` landed, sent in answer to that accept. The
        // desktop has retired the birth. Honoured only from the subscriber
        // holding this exact binding: the home retires it and sends no
        // release. Then, by `reason`:
        //  - `replaced`: the jar it lived in was switched or wiped (the
        //    saved-logins toggle, Forget saved logins, a desktop-state reset,
        //    or its remote partition removed for the account still signed
        //    in), and the person still wants the tab where it was. Sent once
        //    that jar is in place, so the create the home places the tab again
        //    with lands in it.
        //  - `closedHere`: the task is no longer editable in that window, so
        //    the tab is closed for good on this route. Sent at once. The home
        //    does not place it again here.
        kind: z.literal("electronTabGuestClosed"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
        reason: electronTabGuestClosedReasonSchema,
      })
      .strict(),
  ),
] as const;

export const browserSessionsClientFrameV26Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV25Schema.options,
    ...browserSessionsClientFrameV26Arms,
  ]),
);
export type BrowserSessionsClientFrameV26 = z.infer<
  typeof browserSessionsClientFrameV26Schema
>;

// --- browser.sessions@2.7: a removal names the copy it ended --------------
//
// No new frame kind: the two delta arms are replaced by ones whose removed
// keys carry `valueDigest` and whose removals name themselves (`removalId`),
// a primary one sent again saying it carries its removals alone
// (`removalsOnly`), and the forget arm by one naming its desktop
// (`writerId`). A 2.6 peer's strict arms reject those keys, so a sender
// projects with `projectBrowserSessionsClientFrameToV26`, which drops them.

/** Frozen 2.7-2.13 shape; 2.14 marks a change the person's own use made. */
const browserSessionsPrimaryProfileDeltaFrameV27Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("primaryProfileDelta"),
      ...textFrameFields,
      ...browserPrimaryProfileDeltaSchema.shape,
      /**
       * Names this delta's removals, so the home can say its store holds
       * them (`primaryProfileRemovalApplied`): a UUID the desktop mints
       * exactly when `removedKeys` is non-empty, `null` otherwise. Until
       * that answer, the desktop takes no sign-in for the delta's site from
       * that home. A delta with removals and no id is applied as before and
       * never answered.
       */
      removalId: z.string().nullable().default(null),
      /**
       * `true` on a named delta the desktop sends again, unanswered, on a
       * new connection: it carries its removals alone, so the home applies
       * those and buries nothing by absence. `false` on every delta as it
       * happens, whose `cookies` are the domain's complete picture, empty
       * included.
       */
      removalsOnly: z.boolean().default(false),
    })
    .strict(),
);

/** Frozen 2.7-2.13 shape; 2.14 marks a change the person's own use made. */
const browserSessionsRemotePartitionCookiesDeltaFrameV27Schema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("remotePartitionCookiesDelta"),
        ...textFrameFields,
        ...browserRemotePartitionCookiesDeltaSchema.shape,
      })
      .strict(),
);

/** The frozen `browser.sessions` client line, `@2.7`. */
export const browserSessionsClientFrameV27Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserSessionsPrimaryProfileDeltaFrameV27Schema,
    browserSessionsRemotePartitionCookiesDeltaFrameV27Schema,
    z
      .object({
        kind: z.literal("forgetRemotePartitionCookies"),
        ...textFrameFields,
        ...browserForgetRemotePartitionCookiesSchema.shape,
      })
      .strict(),
    ...withoutArms(browserSessionsClientFrameV26Schema.options, [
      browserSessionsPrimaryProfileDeltaFrameV26Schema,
      browserSessionsRemotePartitionCookiesDeltaFrameV26Schema,
      browserSessionsForgetRemotePartitionCookiesFrameV26Schema,
    ]),
  ]),
);
export type BrowserSessionsClientFrameV27 = z.infer<
  typeof browserSessionsClientFrameV27Schema
>;

/** The live client line; 2.8 hosts require the hybrid attestation. */
export const browserSessionsClientFrameV28Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserSessionsClientFrameV27Schema.options,
    z
      .object({
        kind: z.literal("desktopIdentityHybridAttest"),
        ...requestFrameFields,
        publicKey: z.base64().max(128),
        keystoreId: z.string().max(64),
        signature: z.base64().max(128),
        // 1,952 bytes end in one pad byte; the final sextet's low two bits
        // must be zero. The 3,309-byte signature has no padding.
        mlDsaPublicKey: z
          .base64()
          .regex(/^[A-Za-z0-9+/]{2602}[AEIMQUYcgkosw048]=$/),
        mlDsaSignature: z.base64().regex(/^[A-Za-z0-9+/]{4412}$/),
        jarEligible: z.boolean(),
      })
      .strict(),
  ]),
);

const browserCdpRequestV29FrameSchema = lazySchema(() =>
  browserCdpRequestFrameSchema.extend({ command: browserCdpCommandV29Schema }),
);
const browserCdpResultV29FrameSchema = lazySchema(() =>
  browserCdpResultFrameSchema.extend({ result: browserCdpResultV29Schema }),
);

// The 2.8 arms stay frozen; 2.9/2.10 replace only the arms whose shapes grew.
const browserSessionsElectronViewportRequestV210Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("electronViewportRequest"),
      ...requestFrameFields,
      sessionId: z.string(),
      tabId: z.string(),
      registrationId: z.string(),
      revision: z.number().int().nonnegative(),
      intent: browserViewportIntentSchema,
      geometry: browserViewportGeometrySchema,
      touch: z.boolean(),
      remoteHolder: z.boolean(),
    })
    .strict(),
);

export const browserSessionsServerFrameV210Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserSessionsSnapshotFrameSchema.extend({
      sessions: z.array(browserSessionInfoSchema),
    }),
    ...withoutArms(browserSessionsServerFrameV28Schema.options, [
      browserSessionsSnapshotFrameSchema,
      browserSessionsSessionCreatedFrameSchema,
      browserSessionsSessionUpdatedFrameSchema,
      browserCdpRequestFrameSchema,
      browserSessionsViewportStateV28Schema,
      browserSessionsElectronViewportRequestV28Schema,
    ]),
    browserSessionsSessionCreatedFrameSchema.extend({
      session: browserSessionInfoSchema,
    }),
    browserSessionsSessionUpdatedFrameSchema.extend({
      session: browserSessionInfoSchema,
    }),
    browserCdpRequestV29FrameSchema,
    browserViewportStateSchema.extend({
      kind: z.literal("viewportState"),
      ...textFrameFields,
    }),
    browserSessionsElectronViewportRequestV210Schema,
  ]),
);
export type BrowserSessionsServerFrameV210 = z.infer<
  typeof browserSessionsServerFrameV210Schema
>;
export const browserSessionsServerFrameV29Schema =
  browserSessionsServerFrameV210Schema;
export type BrowserSessionsServerFrameV29 = BrowserSessionsServerFrameV210;

const browserCdpRequestV211FrameSchema = lazySchema(() =>
  browserCdpRequestFrameSchema.extend({ command: browserCdpCommandV211Schema }),
);
export const browserSessionsServerFrameV211Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpRequestV211FrameSchema,
    browserSessionsElectronViewportRequestV210Schema.extend({
      phoneDensity: z.boolean(),
    }),
    ...withoutArms(browserSessionsServerFrameV210Schema.options, [
      browserCdpRequestV29FrameSchema,
      browserSessionsElectronViewportRequestV210Schema,
    ]),
  ]),
);
export type BrowserSessionsServerFrameV211 = z.infer<
  typeof browserSessionsServerFrameV211Schema
>;

const cdpRequestV212 = lazySchema(() =>
  browserCdpRequestFrameSchema.extend({ command: browserCdpCommandSchema }),
);
export const browserSessionsServerFrameV212Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    cdpRequestV212,
    ...withoutArms(browserSessionsServerFrameV211Schema.options, [
      browserCdpRequestV211FrameSchema,
    ]),
  ]),
);

const browserSessionsServerFrameV215Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    // Answers one `electronTabSeedRequest`, on the connection that asked. The
    // cookies the home holds for the address's own site, as a
    // `createElectronTab` for it would carry them; `null` when it gives none.
    z
      .object({
        kind: z.literal("electronTabSeedResult"),
        ...requestFrameFields,
        seedStorageState: browserStorageStateSchema.nullable(),
      })
      .strict(),
    ...browserSessionsServerFrameV212Schema.options,
  ]),
);
// Only the desktop that is drawing this tab sees the viewer's sample. The
// host keeps the reply and the CDP command free of image data.
export const browserSessionsServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    cdpRequestV212.extend({
      pictureStamp: z.string().min(1).max(128).optional(),
    }),
    z
      .object({
        kind: z.literal("checkNativePicture"),
        ...requestFrameFields,
        tabId: z.string(),
        registrationId: z.string(),
        remainingMs: z.number().int().positive().max(2000),
        frameDocument: z
          .object({
            captureGeneration: z.number().int().nonnegative(),
            navigationGeneration: z.number().int().nonnegative(),
            viewGeneration: z.number().int().nonnegative(),
          })
          .strict(),
        proof: z.discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("touch"),
              bytes: z.string().min(4).max(53336),
              resizeRevision: z.number().int().nonnegative().optional(),
              stripBytes: z.number().int().positive().max(40000),
              x: z.number().min(0).max(1),
              y: z.number().min(0).max(1),
              displayHeight: z.number().positive().max(16384),
              seq: z.number().int().nonnegative(),
            })
            .strict(),
          z
            .object({
              kind: z.literal("typing"),
              miniature: z.string().min(4).max(53336),
              documentToken: z.string().min(1).max(256),
              targetToken: z.string().min(1).max(256),
            })
            .strict(),
        ]),
      })
      .strict(),
    ...withoutArms(browserSessionsServerFrameV215Schema.options, [
      cdpRequestV212,
    ]),
  ]),
);
export type BrowserSessionsServerFrame = z.infer<
  typeof browserSessionsServerFrameSchema
>;

export const browserSessionsClientFrameV29Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpResultV29FrameSchema,
    ...withoutArms(browserSessionsClientFrameV28Schema.options, [
      browserCdpResultFrameSchema,
      browserSessionsReportViewportV28Schema,
    ]),
    browserViewportGeometrySchema.extend({
      kind: z.literal("reportViewport"),
      ...textFrameFields,
      sessionId: z.string(),
      tabId: z.string(),
      viewerId: z.string().min(1).max(128),
      claim: z.boolean(),
      touch: z.boolean(),
    }),
    z
      .object({
        kind: z.literal("takeOverTab"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        viewerId: z.string().min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal("releaseTab"),
        ...textFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        viewerId: z.string().min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal("retryCrashedTab"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        viewerId: z.string().min(1).max(128),
      })
      .strict(),
  ]),
);
export type BrowserSessionsClientFrameV29 = z.infer<
  typeof browserSessionsClientFrameV29Schema
>;

// 2.11: `electronViewportResult` confirms whether real touch was applied on the
// guest, and `cdpResult` carries desktop touch-gesture outcomes and pinch scale.
const browserCdpResultV211FrameSchema = lazySchema(() =>
  browserCdpResultFrameSchema.extend({ result: browserCdpResultV211Schema }),
);
export const browserSessionsClientFrameV211Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpResultV211FrameSchema,
    z
      .object({
        kind: z.literal("electronViewportResult"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
        revision: z.number().int().nonnegative(),
        result: z.discriminatedUnion("ok", [
          z
            .object({
              ok: z.literal(true),
              applied: browserViewportGeometrySchema,
              touch: z.boolean().optional(),
            })
            .strict(),
          z
            .object({ ok: z.literal(false), message: z.string().max(2048) })
            .strict(),
        ]),
      })
      .strict(),
    ...withoutArms(browserSessionsClientFrameV29Schema.options, [
      browserCdpResultV29FrameSchema,
      browserSessionsElectronViewportResultV21Schema,
    ]),
  ]),
);

/** The frozen `browser.sessions` client line, `@2.12` and `@2.13`. */
export const browserSessionsClientFrameV212Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCdpResultFrameSchema.extend({ result: browserCdpResultSchema }),
    ...withoutArms(browserSessionsClientFrameV211Schema.options, [
      browserCdpResultV211FrameSchema,
    ]),
  ]),
);
export type BrowserSessionsClientFrameV212 = z.infer<
  typeof browserSessionsClientFrameV212Schema
>;

// --- browser.sessions@2.14: the person's own use of a page ----------------
//
// No new frame kind. An arm a peer on 2.13 or older rejects, or would read
// wrongly, is projected with `projectBrowserSessionsClientFrameToV212`. A
// field an older desktop does not send reads as its default here.

/**
 * `justUsed`, on a change of a site's cookies: the person gave input to a page
 * of that site in the last minute, on the page itself and not on content of
 * the site inside another. Never for input an agent dispatched. Such a change
 * is the last word on the site, whichever desktop its cookies came from until
 * now; any other leaves another desktop's site alone but for the removals it
 * names.
 */
const justUsedField = { justUsed: z.boolean().default(false) };

export const browserSessionsClientFrameV214Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    electronTabStateFrameSchema.extend({
      // The person's last input to this page is less than a minute old. Sent
      // again when it changes. An agent's input never sets it. It is what
      // keeps a machine that sleeps awake for a native tab; `viewed` does not.
      inUse: z.boolean().default(false),
    }),
    browserSessionsPrimaryProfileDeltaFrameV27Schema.extend(justUsedField),
    browserSessionsRemotePartitionCookiesDeltaFrameV27Schema.extend(
      justUsedField,
    ),
    browserSessionsPrimaryProfileCapturedFrameV20Schema.extend({
      // The registrable domains a login import just wrote, on the capture that
      // carries it; empty on any other. They count as just used.
      importedSites: z.array(z.string()).default([]),
    }),
    browserSessionsLifecycleReadyOnDemandFrameV22Schema.extend({
      // `null` as on `electronTabLifecycleReady`: an app with no host of its
      // own, or none it can name.
      coLocatedHostId: z.string().nullable(),
    }),
    ...withoutArms(browserSessionsClientFrameV212Schema.options, [
      electronTabStateFrameSchema,
      browserSessionsPrimaryProfileDeltaFrameV27Schema,
      browserSessionsRemotePartitionCookiesDeltaFrameV27Schema,
      browserSessionsPrimaryProfileCapturedFrameV20Schema,
      browserSessionsLifecycleReadyOnDemandFrameV22Schema,
    ]),
  ]),
);

export type BrowserSessionsClientFrameV214 = z.infer<
  typeof browserSessionsClientFrameV214Schema
>;

// --- browser.sessions@2.15: saved logins for an address typed in a tab -----

export const browserSessionsClientFrameV215Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    // The person is taking a tab of theirs to `url` from the tile, and the
    // desktop holds the load for the home's saved logins of that site. Only on
    // a tab this connection holds; answered with `electronTabSeedResult`.
    z
      .object({
        kind: z.literal("electronTabSeedRequest"),
        ...requestFrameFields,
        sessionId: z.string(),
        tabId: z.string(),
        registrationId: z.string(),
        url: z.string(),
      })
      .strict(),
    ...browserSessionsClientFrameV214Schema.options,
  ]),
);
const resizedEmbedsSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("resizedEmbeds"),
      hasBinaryPayload: z.literal(false),
      revision: z.number().int().nonnegative(),
      regions: z
        .array(
          z
            .object({
              left: z.number().min(0).max(1),
              top: z.number().min(0).max(1),
              right: z.number().min(0).max(1),
              bottom: z.number().min(0).max(1),
              ready: z.boolean(),
            })
            .strict(),
        )
        .max(32),
    })
    .strict(),
);
export type BrowserResizedEmbeds = z.infer<typeof resizedEmbedsSchema>;

export const browserSessionsClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("nativePictureResult"),
        ...requestFrameFields,
        matched: z.boolean(),
      })
      .strict(),
    resizedEmbedsSchema.extend({
      tabId: z.string(),
      registrationId: z.string(),
    }),
    ...browserSessionsClientFrameV215Schema.options,
  ]),
);
export type BrowserSessionsClientFrame = z.infer<
  typeof browserSessionsClientFrameSchema
>;

/** The server frame kinds `@2.3` added; a 2.2 peer is sent none of them. */
export const BROWSER_SESSIONS_V23_SERVER_FRAME_KINDS = [
  "startNativeCapture",
  "stopNativeCapture",
  "resetNativeInput",
  "electronDialogOwner",
  "answerElectronDialog",
  "releaseStaleElectronGuest",
] as const satisfies readonly BrowserSessionsServerFrame["kind"][];

/** The client frame kinds `@2.3` added; a 2.2 peer is sent none of them. */
export const BROWSER_SESSIONS_V23_CLIENT_FRAME_KINDS = [
  "desktopDevToolsPort",
  "nativeCaptureRouteCapability",
  "nativeCaptureBindingCapability",
  "nativeCaptureStopped",
  "electronTabTakeover",
  "electronDialogOpened",
  "electronDialogClosed",
  "nativeGuestReleaseRouteCapability",
] as const satisfies readonly BrowserSessionsClientFrame["kind"][];

/** The server frame kinds `@2.4` added; a 2.3 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V24_SERVER_FRAME_KINDS = [
  "remoteDesktopLifecycleAcceptance",
  "openTabOnWindowResult",
] as const satisfies readonly BrowserSessionsServerFrame["kind"][];

/** The client frame kinds `@2.4` added; a 2.3 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V24_CLIENT_FRAME_KINDS = [
  "remoteDesktopLifecycleReady",
  "openTabOnWindow",
] as const satisfies readonly BrowserSessionsClientFrame["kind"][];

/** The server frame kinds `@2.5` added; a 2.4 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V25_SERVER_FRAME_KINDS = [
  "reopenTabHereResult",
] as const satisfies readonly BrowserSessionsServerFrame["kind"][];

/** The client frame kinds `@2.5` added; a 2.4 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V25_CLIENT_FRAME_KINDS = [
  "reopenTabHere",
] as const satisfies readonly BrowserSessionsClientFrame["kind"][];

/** The client frame kinds `@2.6` added; a 2.5 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V26_CLIENT_FRAME_KINDS = [
  "remotePartitionCookiesSnapshot",
  "remotePartitionCookiesDelta",
  "forgetRemotePartitionCookies",
  "remotePartitionReleaseFlushed",
  "electronTabGuestClosed",
] as const satisfies readonly BrowserSessionsClientFrame["kind"][];

/** The server frame kinds `@2.6` added; a 2.5 or older peer is sent none of them. */
export const BROWSER_SESSIONS_V26_SERVER_FRAME_KINDS = [
  "remotePartitionForgetApplied",
] as const satisfies readonly BrowserSessionsServerFrame["kind"][];

export function projectBrowserTabInfoToV24(
  tab: z.infer<typeof browserTabInfoV28Schema>,
): BrowserTabInfoV24 {
  return {
    tabId: tab.tabId,
    url: tab.url,
    originTier: tab.originTier,
    status: tab.status,
    title: tab.title,
    viewed: tab.viewed,
    drivenBy: tab.drivenBy,
    boundWindowId: tab.boundWindowId,
  };
}

export function projectBrowserSessionInfoToV24(
  session: z.infer<typeof browserSessionInfoV28Schema>,
): BrowserSessionInfoV24 {
  return {
    sessionId: session.sessionId,
    scope: session.scope,
    hostId: session.hostId,
    profile: session.profile,
    lastActivityAt: session.lastActivityAt,
    runtime: session.runtime,
    tabs: session.tabs.map(projectBrowserTabInfoToV24),
  };
}

export type BrowserSessionsServerFrameV28 = z.infer<
  typeof browserSessionsServerFrameV28Schema
>;
export type BrowserSessionsClientFrameV28 = z.infer<
  typeof browserSessionsClientFrameV28Schema
>;

const V211_AND_LATER_CDP_COMMAND_SET: ReadonlySet<string> = new Set([
  ...BROWSER_CDP_V211_COMMAND_KINDS,
  ...BROWSER_CDP_V212_COMMAND_KINDS,
]);

function isV211OrLaterCdpCommand(
  command: BrowserCdpCommand,
): command is Extract<
  BrowserCdpCommand,
  { kind: BrowserCdpV211CommandKind | BrowserCdpV212CommandKind }
> {
  return V211_AND_LATER_CDP_COMMAND_SET.has(command.kind);
}

export function projectBrowserSessionsServerFrameToV211(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV211 | null {
  if (
    frame.kind === "checkNativePicture" ||
    (frame.kind === "cdpRequest" && frame.pictureStamp !== undefined) ||
    frame.kind === "electronTabSeedResult"
  )
    return null;
  if (frame.kind !== "cdpRequest") return frame;
  return frame.command.kind === "cdpResolveClosedRoot"
    ? null
    : { ...frame, command: frame.command };
}

export function projectBrowserSessionsServerFrameToV210(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV210 | null {
  if (
    frame.kind === "checkNativePicture" ||
    (frame.kind === "cdpRequest" && frame.pictureStamp !== undefined) ||
    frame.kind === "electronTabSeedResult"
  )
    return null;
  if (frame.kind === "cdpRequest") {
    return isV211OrLaterCdpCommand(frame.command)
      ? null
      : { ...frame, command: frame.command };
  }
  if (frame.kind === "electronViewportRequest") {
    const { phoneDensity: _phoneDensity, ...rest } = frame;
    return rest;
  }
  return frame;
}

export const projectBrowserSessionsServerFrameToV29 =
  projectBrowserSessionsServerFrameToV210;

export function projectBrowserSessionsServerFrameToV28(
  live: BrowserSessionsServerFrame | BrowserSessionsServerFrameV210,
): BrowserSessionsServerFrameV28 | null {
  if (
    live.kind === "checkNativePicture" ||
    (live.kind === "cdpRequest" && "pictureStamp" in live) ||
    live.kind === "electronTabSeedResult"
  )
    return null;
  if (live.kind === "cdpRequest" && isV211OrLaterCdpCommand(live.command)) {
    return null;
  }
  const frame: BrowserSessionsServerFrameV210 =
    live.kind === "electronViewportRequest" && "phoneDensity" in live
      ? (({ phoneDensity: _phoneDensity, ...rest }) => rest)(live)
      : (live as BrowserSessionsServerFrameV210);
  switch (frame.kind) {
    case "snapshot":
      return { ...frame, sessions: frame.sessions.map(projectSessionToV28) };
    case "sessionCreated":
    case "sessionUpdated":
      return { ...frame, session: projectSessionToV28(frame.session) };
    case "viewportState": {
      const { touch: _touch, ...rest } = frame;
      return rest;
    }
    case "electronViewportRequest": {
      const {
        kind,
        hasBinaryPayload,
        requestId,
        sessionId,
        tabId,
        registrationId,
        revision,
        intent,
        geometry,
      } = frame;
      return {
        kind,
        hasBinaryPayload,
        requestId,
        sessionId,
        tabId,
        registrationId,
        revision,
        intent,
        geometry,
      };
    }
    case "cdpRequest":
      return frame.command.kind === "cdpDispatchTouchEvent" ||
        frame.command.kind === "cdpApplyTextEdit"
        ? null
        : { ...frame, command: frame.command };
    default:
      return frame;
  }
}
function projectSessionToV28(
  session: BrowserSessionInfo,
): z.infer<typeof browserSessionInfoV28Schema> {
  return {
    ...session,
    tabs: session.tabs.map(({ agentDriven: _agentDriven, ...tab }) => tab),
  };
}
/** A live client frame as a 2.14 peer may receive it: no `electronTabSeedRequest`. */
export function projectBrowserSessionsClientFrameToV214(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV214 | null {
  return frame.kind === "resizedEmbeds" ||
    frame.kind === "nativePictureResult" ||
    frame.kind === "electronTabSeedRequest"
    ? null
    : frame;
}

/**
 * A live client frame as a 2.12 or 2.13 peer may receive it: without the 2.14
 * fields. An app with no host of its own cannot say so on demand there, so it
 * reports itself ready as any other app without one does.
 */
export function projectBrowserSessionsClientFrameToV212(
  live: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV212 | null {
  const frame = projectBrowserSessionsClientFrameToV214(live);
  if (frame === null) return null;
  switch (frame.kind) {
    case "electronTabState": {
      const { inUse: _inUse, ...rest } = frame;
      return rest;
    }
    case "primaryProfileDelta":
    case "remotePartitionCookiesDelta": {
      const { justUsed: _justUsed, ...rest } = frame;
      return rest;
    }
    case "primaryProfileCaptured": {
      const { importedSites: _importedSites, ...rest } = frame;
      return rest;
    }
    case "electronTabLifecycleReadyOnDemand": {
      const { coLocatedHostId } = frame;
      return coLocatedHostId === null
        ? { ...frame, kind: "electronTabLifecycleReady", coLocatedHostId }
        : { ...frame, coLocatedHostId };
    }
    default:
      return frame;
  }
}

export function projectBrowserSessionsClientFrameToV29(
  live: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV29 | null {
  const frame = projectBrowserSessionsClientFrameToV212(live);
  if (frame === null) return null;
  if (frame.kind === "electronViewportResult") {
    return frame.result.ok
      ? {
          ...frame,
          result: { ok: true, applied: frame.result.applied },
        }
      : frame;
  }
  if (frame.kind === "cdpResult") {
    if (V211_AND_LATER_CDP_COMMAND_SET.has(frame.result.kind)) return null;
    if (frame.result.kind === "cdpDispatchTouchEvent" && frame.result.ok) {
      return {
        ...frame,
        result: { kind: "cdpDispatchTouchEvent", ok: true },
      };
    }
    return { ...frame, result: browserCdpResultV29Schema.parse(frame.result) };
  }
  return frame;
}

export function projectBrowserSessionsClientFrameToV28(
  live: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV28 | null {
  const frame = projectBrowserSessionsClientFrameToV29(live);
  if (frame === null) return null;
  switch (frame.kind) {
    case "takeOverTab":
    case "releaseTab":
    case "retryCrashedTab":
      return null;
    case "reportViewport": {
      const { touch: _touch, ...rest } = frame;
      return rest;
    }
    case "cdpResult":
      return frame.result.kind === "cdpDispatchTouchEvent" ||
        frame.result.kind === "cdpApplyTextEdit"
        ? null
        : { ...frame, result: browserCdpResultV23Schema.parse(frame.result) };
    default:
      return frame;
  }
}

/** A 2.7 peer cannot receive the 2.8 hybrid challenge. */
export function projectBrowserSessionsServerFrameToV27(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV27 | null {
  const v28 = projectBrowserSessionsServerFrameToV28(frame);
  return v28 === null || v28.kind === "desktopIdentityHybridChallenge"
    ? null
    : v28;
}

/**
 * A live server frame as a 2.6 peer may receive it, or `null` for a 2.7+
 * kind. Frames 2.6 already spoke pass through unchanged.
 */
export function projectBrowserSessionsServerFrameToV26(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV26 | null {
  const v27 = projectBrowserSessionsServerFrameToV27(frame);
  if (v27 === null) return null;
  switch (v27.kind) {
    case "remotePartitionRemovalApplied":
    case "primaryProfileRemovalApplied":
      return null;
    default:
      return v27;
  }
}

/**
 * A live server frame as a 2.5 peer may receive it, or `null` for a 2.6+ frame
 * kind. Frames 2.5 already spoke pass through unchanged.
 */
export function projectBrowserSessionsServerFrameToV25(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV25 | null {
  const v26 = projectBrowserSessionsServerFrameToV26(frame);
  if (v26 === null) return null;
  switch (v26.kind) {
    case "remotePartitionForgetApplied":
      return null;
    default:
      return v26;
  }
}

/**
 * A live server frame as a 2.4 peer may receive it, stripping the 2.5 fields
 * (`nativePlacement` on tabs, `openedBy` on sessions) and dropping 2.5+ frame
 * kinds.
 */
export function projectBrowserSessionsServerFrameToV24(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV24 | null {
  const v25 = projectBrowserSessionsServerFrameToV25(frame);
  if (v25 === null) return null;
  switch (v25.kind) {
    case "reopenTabHereResult":
      return null;
    case "snapshot":
      return {
        ...v25,
        sessions: v25.sessions.map(projectBrowserSessionInfoToV24),
      };
    case "sessionCreated":
    case "sessionUpdated":
      return {
        ...v25,
        session: projectBrowserSessionInfoToV24(v25.session),
      };
    default:
      return v25;
  }
}

/**
 * A live client frame as a 2.5 peer may receive it, or `null` for a 2.6 frame
 * kind. Frames 2.5 already spoke pass through as a 2.6 peer receives them.
 */
export function projectBrowserSessionsClientFrameToV25(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV25 | null {
  const v26 = projectBrowserSessionsClientFrameToV26(frame);
  if (v26 === null) return null;
  switch (v26.kind) {
    case "remotePartitionCookiesSnapshot":
    case "remotePartitionCookiesDelta":
    case "forgetRemotePartitionCookies":
    case "remotePartitionReleaseFlushed":
    case "electronTabGuestClosed":
      return null;
    default:
      return v26;
  }
}

/**
 * A primary-jar delta as a peer on 2.6 or older takes it, `@1` included: keys
 * without the 2.7 value digest, no removal id or removals-only mark, and no
 * removal made within the sender's first minute, which a sender on those
 * lines held back (`withinRemovalGrace`).
 */
export function projectBrowserPrimaryProfileDeltaToV26(
  frame: Extract<
    BrowserSessionsClientFrameV28,
    { kind: "primaryProfileDelta" }
  >,
): Extract<BrowserSessionsClientFrameV26, { kind: "primaryProfileDelta" }> {
  return {
    kind: frame.kind,
    hasBinaryPayload: frame.hasBinaryPayload,
    domain: frame.domain,
    cookies: frame.cookies,
    removedKeys: frame.removedKeys.flatMap(
      ({ domain, name, path, withinRemovalGrace }) =>
        withinRemovalGrace ? [] : [{ domain, name, path }],
    ),
    issuedAt: frame.issuedAt,
  };
}

/** A 2.7 peer cannot receive the 2.8 hybrid attestation. */
export function projectBrowserSessionsClientFrameToV27(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV27 | null {
  const v28 = projectBrowserSessionsClientFrameToV28(frame);
  return v28 === null || v28.kind === "desktopIdentityHybridAttest"
    ? null
    : v28;
}

/**
 * A live client frame as a 2.6 peer may receive it, or null for a 2.8 kind.
 * Removed keys omit the 2.7 value digest, which that peer's strict arms reject;
 * a delta omits its
 * removal id or removals-only mark, and a forget without its writer.
 * The removal is then unconditional, as every removal was before 2.7, and
 * never answered.
 */
export function projectBrowserSessionsClientFrameToV26(
  live: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV26 | null {
  const frame = projectBrowserSessionsClientFrameToV27(live);
  if (frame === null) return null;
  switch (frame.kind) {
    case "primaryProfileDelta":
      return projectBrowserPrimaryProfileDeltaToV26(frame);
    case "remotePartitionCookiesDelta":
      return {
        kind: frame.kind,
        hasBinaryPayload: frame.hasBinaryPayload,
        domain: frame.domain,
        cookies: frame.cookies,
        removedKeys: frame.removedKeys.map(({ domain, name, path }) => ({
          domain,
          name,
          path,
        })),
        capturedAt: frame.capturedAt,
      };
    case "forgetRemotePartitionCookies":
      return {
        kind: frame.kind,
        hasBinaryPayload: frame.hasBinaryPayload,
        forgottenAt: frame.forgottenAt,
      };
    default:
      return frame;
  }
}

/**
 * A live client frame as a 2.4 peer may receive it, or `null` for a 2.5+ frame
 * kind. Frames 2.4 already spoke pass through unchanged.
 */
export function projectBrowserSessionsClientFrameToV24(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV24 | null {
  const v25 = projectBrowserSessionsClientFrameToV25(frame);
  if (v25 === null) return null;
  switch (v25.kind) {
    case "reopenTabHere":
      return null;
    default:
      return v25;
  }
}

/**
 * A live server frame as a 2.3 peer may receive it, or `null` for a 2.4+ frame
 * kind. Frames 2.3 already spoke have 2.5 tab fields stripped.
 */
export function projectBrowserSessionsServerFrameToV23(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV23 | null {
  const v24 = projectBrowserSessionsServerFrameToV24(frame);
  if (v24 === null) return null;
  switch (v24.kind) {
    case "remoteDesktopLifecycleAcceptance":
    case "openTabOnWindowResult":
      return null;
    default:
      return v24;
  }
}

/**
 * A live client frame as a 2.3 peer may receive it, or `null` for a 2.4+ frame
 * kind. Frames 2.3 already spoke pass through unchanged.
 */
export function projectBrowserSessionsClientFrameToV23(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV23 | null {
  const v24 = projectBrowserSessionsClientFrameToV24(frame);
  if (v24 === null) return null;
  switch (v24.kind) {
    case "remoteDesktopLifecycleReady":
    case "openTabOnWindow":
      return null;
    default:
      return v24;
  }
}

/**
 * A live server frame as a 2.2 peer may receive it, or `null` for a 2.3/2.4
 * frame kind or a `cdpRequest` carrying a 2.3 command. Frames 2.2 already spoke
 * pass through unchanged; the 2.1 viewport frames keep their own gate.
 */
export function projectBrowserSessionsServerFrameToV22(
  frame: BrowserSessionsServerFrame,
): BrowserSessionsServerFrameV21 | null {
  const v23 = projectBrowserSessionsServerFrameToV23(frame);
  if (v23 === null) return null;
  switch (v23.kind) {
    case "startNativeCapture":
    case "stopNativeCapture":
    case "resetNativeInput":
    case "electronDialogOwner":
    case "answerElectronDialog":
    case "releaseStaleElectronGuest":
      return null;
    case "cdpRequest": {
      const command = projectBrowserCdpCommandToV20(v23.command);
      return command === null ? null : { ...v23, command };
    }
    default:
      return v23;
  }
}

/**
 * A live client frame as a 2.2 peer may receive it, or `null` for a 2.3/2.4
 * frame kind or a `cdpResult` answering a 2.3 command. Frames 2.2 already spoke
 * pass through unchanged.
 */
export function projectBrowserSessionsClientFrameToV22(
  frame: BrowserSessionsClientFrame,
): BrowserSessionsClientFrameV22 | null {
  const v23 = projectBrowserSessionsClientFrameToV23(frame);
  if (v23 === null) return null;
  switch (v23.kind) {
    case "desktopDevToolsPort":
    case "nativeCaptureRouteCapability":
    case "nativeCaptureBindingCapability":
    case "nativeCaptureStopped":
    case "electronTabTakeover":
    case "electronDialogOpened":
    case "electronDialogClosed":
    case "nativeGuestReleaseRouteCapability":
      return null;
    case "cdpResult": {
      const result = projectBrowserCdpResultToV20(v23.result);
      return result === null ? null : { ...v23, result };
    }
    case "electronTabState":
      return projectElectronTabStateToV20(v23);
    default:
      return v23;
  }
}

/**
 * A tab state as every line before 2.3 parses it: without `userActivated`,
 * which their `.strict()` arm refuses. Field by field, so a later field is
 * dropped here rather than passed through.
 */
export function projectElectronTabStateToV20(
  frame: Extract<BrowserSessionsClientFrameV212, { kind: "electronTabState" }>,
): Extract<BrowserSessionsClientFrameV22, { kind: "electronTabState" }> {
  return {
    kind: frame.kind,
    hasBinaryPayload: frame.hasBinaryPayload,
    registrationId: frame.registrationId,
    sessionId: frame.sessionId,
    tabId: frame.tabId,
    url: frame.url,
    title: frame.title,
    status: frame.status,
    viewed: frame.viewed,
  };
}

/**
 * The `browser.sessions` server frames a desktop RENDERER may see.
 *
 * The jar plane lives in the desktop main process, so every frame that
 * carries cookies, a storage state, key material or a signing challenge is
 * consumed there and never projected outward. This type is the compile-time
 * half of that rule: the projection is typed as this, so a new jar frame that
 * is not named in the exclusion below is a type error at the projection
 * instead of a cookie array arriving in a renderer.
 */
export const BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS = [
  "createElectronTab",
  "electronTabAccepted",
  "releaseElectronTab",
  "cdpRequest",
  "electronViewportRequest",
  "capturePrimaryProfile",
  "primaryProfileObserved",
  "storeKeyWrapRequest",
  "storeKeyUnwrapRequest",
  "desktopIdentityChallenge",
  "desktopIdentityHybridChallenge",
  "primaryProfileCaptureAck",
  "primaryProfileForgetLedgerAck",
  // 2.3: native capture, input reset, dialog control and the stale-guest
  // release are produced and consumed in main.
  "startNativeCapture",
  "stopNativeCapture",
  "resetNativeInput",
  "electronDialogOwner",
  "answerElectronDialog",
  "releaseStaleElectronGuest",
  // 2.6: the answer to a remote partition's forget retires main's pending
  // forget, and main is the only reader.
  "remotePartitionForgetApplied",
  // 2.7: so does the answer to one of its removals, and to one of the
  // primary jar's.
  "remotePartitionRemovalApplied",
  "primaryProfileRemovalApplied",
  // 2.15: the saved logins for an address typed in a tab.
  "electronTabSeedResult",
  "checkNativePicture",
] as const;

export type BrowserSessionsJarServerFrame = Extract<
  BrowserSessionsServerFrame,
  {
    readonly kind: (typeof BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS)[number];
  }
>;

export type BrowserSessionsUxServerFrame = Exclude<
  BrowserSessionsServerFrame,
  BrowserSessionsJarServerFrame
>;

/**
 * The one runtime reading of that set, so the three places that used to spell
 * the eleven kinds out - this type, main's dispatch switch and the direct
 * session's drop - each test membership instead of keeping a copy in step.
 */
export function isBrowserSessionsJarServerFrame<
  TFrame extends BrowserSessionsServerFrame | BrowserSessionsServerFrameV24,
>(frame: TFrame): frame is Extract<TFrame, BrowserSessionsJarServerFrame> {
  return JAR_SERVER_FRAME_KINDS.has(frame.kind);
}

const JAR_SERVER_FRAME_KINDS: ReadonlySet<string> = new Set(
  BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS,
);

/**
 * The second half of the same rule, and the one the exclusion list cannot
 * state: whatever the union is named, no renderer-reachable frame may carry a
 * cookie array, a storage state or key material as a TOP-LEVEL field. A
 * protocol addition that grows one of those fields on a UX frame fails the
 * build here rather than at review.
 *
 * Top-level is the whole reach of an `Extract` over a field name, and the same
 * material nested one object deeper would pass. That half is the desktop's
 * `renderer-reachable-ipc-invariant` suite, which walks each UX frame's SCHEMA
 * to any depth.
 */
type BrowserSessionsUxFrameCarryingJarMaterial = Extract<
  BrowserSessionsUxServerFrame,
  | { readonly cookies: unknown }
  | { readonly storageState: unknown }
  | { readonly rawKey: unknown }
  | { readonly wrappedKey: unknown }
  | { readonly seedStorageState: unknown }
  // The doc above says "or a signing challenge", and these are the two fields
  // that carry one. Without them a future UX server frame that grew a `nonce`
  // or a `signature` would compile straight through the guard.
  | { readonly nonce: unknown }
  | { readonly signature: unknown }
>;
const noJarMaterialReachesARenderer: BrowserSessionsUxFrameCarryingJarMaterial extends never
  ? true
  : never = true;
void noJarMaterialReachesARenderer;

/**
 * The client frames a renderer may ASK for: the four user-initiated tab
 * requests, and nothing else.
 *
 * `forgetLogins` and `clearSite` are deliberately NOT here even though a
 * renderer button starts both. They shred every connected host's slice of the
 * user's logins, so they are produced in main behind its own confirmation,
 * triggered by an action invoke rather than by a frame a renderer could mint
 * on its own (a per-site residual left exactly this hole open, one domain at
 * a time). Everything else on this stream - the tab lifecycle, the jar plane,
 * the forget-ledger digest and the readiness burst - is produced in main from
 * state the renderer does not hold.
 */
export const BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS = [
  "setViewport",
  "reportViewport",
  "takeOverTab",
  "releaseTab",
  "retryCrashedTab",
  "openTab",
  "closeTab",
  "captureTabPreview",
  // A tile asking for a tab on its own window's route. It is a renderer frame
  // by construction: which window a user activated a tile in is a fact only
  // that renderer holds, and it carries no jar material and no capability -
  // the host authorizes it against the stream's scope like every other one.
  "attachTab",
  // Its sibling for a tab bound in ANOTHER window of this desktop. Renderer
  // frame for the same reason: the target window is the fact only the
  // renderer holds, and the host authorizes it against the stream's scope.
  "moveTab",
  // Tile/picker request placing an opened or dormant tab onto the asking
  // remote desktop window when accepted.
  "openTabOnWindow",
  // Explicit "Continue here" / "Continue on phone" reopen request.
  "reopenTabHere",
] as const;

export type BrowserSessionsUxClientFrame = Extract<
  BrowserSessionsClientFrame,
  {
    readonly kind: (typeof BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS)[number];
  }
>;

/**
 * The live browser sessions line. `@1.0` is frozen in `contracts-v1.ts` and
 * served beside it; the host projects these frames down to that shape for a
 * v1.3.0 peer, and the client lifts that peer's frames up to this one.
 */
export const browserSessionsV20 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 0 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV20Schema,
  clientFrameSchema: browserSessionsClientFrameV20Schema,
});

export const browserSessionsV21 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 1 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV21Schema,
  clientFrameSchema: browserSessionsClientFrameV21Schema,
});

export const browserSessionsV22 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 2 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV21Schema,
  clientFrameSchema: browserSessionsClientFrameV22Schema,
});

/**
 * Native capture of desktop-app tabs, pointer input, history navigation and
 * reload, and dialog control. Capture and its dialogs are behind both this
 * minor and the desktop's capability frames, so a 2.3 desktop that declares
 * nothing behaves as a 2.2 one.
 */
export const browserSessionsV23 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 3 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV23Schema,
  clientFrameSchema: browserSessionsClientFrameV23Schema,
});

/**
 * Jar-free remote desktop readiness, acceptance, and explicit per-window
 * placement demand (`openTabOnWindow`).
 */
export const browserSessionsV24 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 4 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV24Schema,
  clientFrameSchema: browserSessionsClientFrameV24Schema,
});

/**
 * Explicit "Continue here" / "Continue on phone" (`reopenTabHere`), tab
 * native placement (`nativePlacement`) and who opened a session (`openedBy`).
 */
export const browserSessionsV25 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 5 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV25Schema,
  clientFrameSchema: browserSessionsClientFrameV25Schema,
});

/**
 * Per-account remote-partition cookie write-back (`remotePartitionCookiesSnapshot`,
 * `remotePartitionCookiesDelta`, `forgetRemotePartitionCookies` and its answer
 * `remotePartitionForgetApplied`), the release-flush answer that orders a
 * reopen after it (`remotePartitionReleaseFlushed`), and the report of a guest
 * the desktop closed itself for a jar it switched or wiped
 * (`electronTabGuestClosed`).
 */
export const browserSessionsV26 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 6 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV26Schema,
  clientFrameSchema: browserSessionsClientFrameV26Schema,
});

/**
 * A witnessed cookie removal names the copy it ended (`valueDigest` on the
 * removed keys of `primaryProfileDelta` and `remotePartitionCookiesDelta`), so
 * a home removes its own copy only when it is that same copy. The removals
 * of both deltas name themselves (`removalId`), and the home answers once it
 * holds them (`remotePartitionRemovalApplied`, `primaryProfileRemovalApplied`).
 * A primary delta sent again unanswered carries its removals alone
 * (`removalsOnly`).
 */
export const browserSessionsV27 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 7 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV27Schema,
  clientFrameSchema: browserSessionsClientFrameV27Schema,
});

export const browserSessionsV28 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 8 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV28Schema,
  clientFrameSchema: browserSessionsClientFrameV28Schema,
});

export const BROWSER_SESSIONS_NATIVE_INPUT_MINOR = 9;
export const browserSessionsV29 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_NATIVE_INPUT_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV210Schema,
  clientFrameSchema: browserSessionsClientFrameV29Schema,
});

/**
 * 2.10: the host admits every viewer's input while an agent acts on a tab it
 * opened, and keeps only the page's size for the agent until the burst ends.
 * Frames are 2.9's; an app on 2.9 or older keeps its own input off while
 * `agentDriven` is true.
 */
export const BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR = 10;
export const browserSessionsV210 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV210Schema,
  clientFrameSchema: browserSessionsClientFrameV29Schema,
});

/**
 * 2.11: `electronViewportRequest` carries `phoneDensity`, `electronViewportResult`
 * confirms guest touch emulation, and curated CDP commands carry desktop touch
 * selection/menu actions and pinch-zoom scale outcomes.
 */
export const BROWSER_SESSIONS_PHONE_DENSITY_MINOR = 11;
export const BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR = 11;
export const browserSessionsV211 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_PHONE_DENSITY_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV211Schema,
  clientFrameSchema: browserSessionsClientFrameV211Schema,
});

/** 2.12: the desktop resolves an element's closed shadow root (`cdpResolveClosedRoot`). */
export const BROWSER_SESSIONS_CLOSED_ROOT_MINOR = 12;
export const browserSessionsV212 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_CLOSED_ROOT_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV212Schema,
  clientFrameSchema: browserSessionsClientFrameV212Schema,
});

/**
 * 2.13: one touch step can move both fingers of a pinch, and the desktop zooms
 * once for the pair. Frames are 2.12's; an app on 2.12 or older zooms for each
 * finger, so it gets one moved finger per step.
 */
export const BROWSER_SESSIONS_PAIRED_TOUCH_MINOR = 13;
export const browserSessionsV213 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_PAIRED_TOUCH_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV212Schema,
  clientFrameSchema: browserSessionsClientFrameV212Schema,
});

/**
 * 2.14: a desktop says when the person themself uses a page (`inUse`,
 * `justUsed`) and which sites a login import wrote (`importedSites`), and one
 * with no host of its own may report itself ready on demand.
 */
export const BROWSER_SESSIONS_PERSON_USE_MINOR = 14;
export const browserSessionsV214 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_PERSON_USE_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV212Schema,
  clientFrameSchema: browserSessionsClientFrameV214Schema,
});

/**
 * 2.15: before a desktop loads an address a person typed in a tab of theirs, it
 * asks the home for the saved logins of that site (`electronTabSeedRequest`,
 * `electronTabSeedResult`). Older peers load it at once, without them.
 */
export const BROWSER_SESSIONS_TYPED_ADDRESS_LOGINS_MINOR = 15;
export const browserSessionsV215 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SESSIONS_TYPED_ADDRESS_LOGINS_MINOR,
  } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameV215Schema,
  clientFrameSchema: browserSessionsClientFrameV215Schema,
});

export const browserSessionsV216 = defineStreamRpcContract({
  method: "browser.sessions",
  schemaVersion: { major: 2, minor: 16 } as const,
  openRequestSchema: browserSessionsOpenRequestSchema,
  serverFrameSchema: browserSessionsServerFrameSchema,
  clientFrameSchema: browserSessionsClientFrameSchema,
});

/** One site the user's stored primary profile still holds cookies for. */
export const browserSavedLoginSiteSchema = lazySchema(() =>
  z
    .object({
      /** Registrable domain (eTLD+1) - never a cookie name, never a value. */
      domain: z.string(),
      /** Newest observation of any live cookie under that domain, host clock. */
      lastSeen: z.number(),
      /**
       * Which host contributed this login, when it was a HEADLESS session on the
       * answering host rather than the user's own desktop jar. `null` means
       * "nothing to attribute": the desktop's own
       * browsing put it here, so there is no other machine to name.
       *
       * It is a `hostId` - the canonical host identity, which the GUI resolves to
       * a display name through the host directory - and the answering host stamps
       * its OWN id from its persisted identity. Nothing a client sends can name a
       * host here.
       *
       * `.default(null)` so a host that predates this field still parses, exactly
       * as the pre-epic slices it reads do.
       */
      contributedByHostId: z.string().nullable().default(null),
    })
    .strict(),
);
export type BrowserSavedLoginSite = z.infer<typeof browserSavedLoginSiteSchema>;

/** No input: the slice read is the caller's own, from the request identity. */
export const browserSavedLoginSitesRequestSchema = lazySchema(() =>
  z.object({}).strict(),
);

/**
 * `sealed` is not "no sites": it is "this host holds no key for you yet", and
 * the two must never render the same way - one is an empty jar, the other is a
 * jar nobody here can open (spec section 6.2). Keeping them separate arms is
 * what lets Settings offer "Connect this desktop to unlock saved logins"
 * instead of claiming the user has no saved logins at all.
 */
export const browserSavedLoginSitesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("sealed") }).strict(),
    z
      .object({
        kind: z.literal("sites"),
        sites: z.array(browserSavedLoginSiteSchema),
      })
      .strict(),
  ]),
);

/**
 * Names only, never values (spec section 7.3). The host projects
 * the registrable domains of the live cookie keys in the caller's own slice;
 * the cookies themselves never leave the host on this path, so a compromised
 * renderer learns which sites the user is signed into and nothing more.
 */
export const browserSavedLoginSitesV10 = defineRpcContract({
  method: "browser.savedLoginSites",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: browserSavedLoginSitesRequestSchema,
  responseSchema: browserSavedLoginSitesResponseSchema,
});

// Both 1.0 arms reject unknown keys. Keep the old wire shape intact and
// project the caller's removal status away for an older app.
const savedLoginRemovalSchema = lazySchema(() =>
  z
    .object({
      attemptId: z.string().min(1),
      state: z.enum(["working", "incomplete", "finished"]),
    })
    .strict(),
);
export type BrowserSavedLoginRemoval = z.infer<typeof savedLoginRemovalSchema>;

// An absent field is an older host. Null means the host checked and has
// no removal to report for this caller.
const browserSavedLoginSitesResponseSchemaV20 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("sealed"),
        removal: savedLoginRemovalSchema.nullish(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("sites"),
        sites: z.array(browserSavedLoginSiteSchema),
        removal: savedLoginRemovalSchema.nullish(),
      })
      .strict(),
  ]),
);
export type BrowserSavedLoginSitesResponse = z.infer<
  typeof browserSavedLoginSitesResponseSchemaV20
>;

export const browserSavedLoginSitesV20 = defineRpcContract({
  method: "browser.savedLoginSites",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: browserSavedLoginSitesRequestSchema,
  responseSchema: browserSavedLoginSitesResponseSchemaV20,
});

export const browserSavedLoginSitesUpgrade = defineUpgradePath<
  typeof browserSavedLoginSitesV10,
  typeof browserSavedLoginSitesV20
>({
  from: browserSavedLoginSitesV10.schemaVersion,
  to: browserSavedLoginSitesV20.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const browserSavedLoginSitesDowngrade = defineDowngradePath<
  typeof browserSavedLoginSitesV20,
  typeof browserSavedLoginSitesV10
>({
  from: browserSavedLoginSitesV20.schemaVersion,
  to: browserSavedLoginSitesV10.schemaVersion,
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value:
      response.kind === "sealed"
        ? { kind: "sealed" }
        : { kind: "sites", sites: response.sites },
  }),
});

const browserScreencastFormatSchema = lazySchema(() => z.enum(["jpeg"]));
export type BrowserScreencastFormat = z.infer<
  typeof browserScreencastFormatSchema
>;

/**
 * The subscription's control tier.
 *
 * A tile drives the tab; `"pip"` and `"viewer"` are read-only, routed to the
 * host's restricted client-frame handler, so an `arm` or an input frame from
 * either is refused and traced rather than dispatched. They differ only in
 * what else they cost the host - a `"pip"` mirrors a tile that is already
 * streaming and is never offered its own video round, while a `"viewer"` is a
 * first-class watcher of the tab (viewed state, its own WebRTC round) that
 * simply has no input rights.
 *
 * NOT AN AUTHORIZATION. The tier is declared by the client and the host
 * applies it verbatim: a modified client sends `"tile"` and drives. Nothing
 * here can be made unforgeable - `transportVantage` is a placement fact (a
 * desktop GUI on a remote host is relay too) and `clientKind` is client text.
 * Input by tier was never the boundary: a client authenticated as this user
 * already drives the tab through the browser MCP and agent RPCs. User
 * authentication is the boundary; this field bounds a cooperating client and
 * denies nothing.
 */
const browserScreencastViewerRoleSchema = lazySchema(() =>
  z.enum(["tile", "pip", "viewer"]),
);
export type BrowserScreencastViewerRole = z.infer<
  typeof browserScreencastViewerRoleSchema
>;

/** Scope-authorized, tab-addressed screencast subscription. */
export const browserScreencastOpenRequestV25Schema = lazySchema(() =>
  z
    .object({
      scope: hostResourceScopeSchema,
      sessionId: z.string(),
      tabId: z.string(),
      maxWidth: z.number().int().positive(),
      maxHeight: z.number().int().positive(),
      quality: z.number().int().min(0).max(100),
      format: browserScreencastFormatSchema,
      role: browserScreencastViewerRoleSchema,
      // The `handoffToken` a successful `openTab` answered this client with, when
      // this viewer is watching the tab that open produced; `null` for any other
      // viewer. The host holds the tab's session where the opener can see it
      // until pixels reach a viewer presenting the token, so a bystander that
      // picked the tab up from a session update does not release it.
      handoffToken: z.string().nullable(),
    })
    .strict(),
);
export const browserScreencastOpenRequestSchema = lazySchema(() =>
  browserScreencastOpenRequestV25Schema.extend({
    viewerId: z.string().min(1).max(128).nullable(),
  }),
);
export type BrowserScreencastOpenRequest = z.infer<
  typeof browserScreencastOpenRequestSchema
>;

export const browserScreencastMetadataSchema = lazySchema(() =>
  z
    .object({
      offsetTop: z.number(),
      pageScaleFactor: z.number(),
      deviceWidth: z.number(),
      deviceHeight: z.number(),
      scrollOffsetX: z.number(),
      scrollOffsetY: z.number(),
      timestamp: z.number(),
    })
    .strict(),
);
export type BrowserScreencastMetadata = z.infer<
  typeof browserScreencastMetadataSchema
>;

const browserScreencastUnsupportedFeatureSchema = lazySchema(() =>
  z.enum(["fileUpload", "download"]),
);
export type BrowserScreencastUnsupportedFeature = z.infer<
  typeof browserScreencastUnsupportedFeatureSchema
>;

/** ICE candidate-pair types telemetry may report - a closed vocabulary. */
export const browserScreencastIcePairTypeSchema = lazySchema(() =>
  z.enum(["host", "srflx", "prflx", "relay", "unknown"]),
);
export type BrowserScreencastIcePairType = z.infer<
  typeof browserScreencastIcePairTypeSchema
>;

/** Full navigation snapshot every time; consumers never reconstruct deltas. */
export const browserNavStateSchema = lazySchema(() =>
  z
    .object({
      url: z.string(),
      canGoBack: z.boolean(),
      canGoForward: z.boolean(),
      loading: z.boolean(),
    })
    .strict(),
);
export type BrowserNavState = z.infer<typeof browserNavStateSchema>;

/**
 * WebRTC video-plane signaling, ridden on `browser.screencast@1.0` as new
 * frame kinds: no third stream method, no minor bump - the contract is
 * pre-release.
 *
 * The host's capture helper page is the offerer: it owns the
 * `RTCPeerConnection` and only creates it once `getDisplayMedia` has a live
 * track, so it - not the client - knows when negotiation can start. The
 * client is therefore always the answerer. `negotiationId` correlates one
 * offer/answer/candidate round; a fallback-and-retry starts a new one, so
 * late candidates from an abandoned round are ignored rather than
 * mis-applied to the next attempt.
 */
/**
 * The candidate fields shared by the per-candidate `iceCandidate` trickle
 * frame and the batch riding `sdpAnswer.candidates` - everything but
 * `negotiationId`, which only the standalone frame needs (the batch's own
 * frame already carries one for the whole array).
 */
const browserScreencastIceCandidateBaseFields = {
  candidate: lazySchema(() => z.string().max(16_384)),
  sdpMid: lazySchema(() => z.string().nullable()),
  sdpMLineIndex: lazySchema(() => z.number().int().nonnegative().nullable()),
} as const;

const browserScreencastIceCandidateFields = {
  negotiationId: lazySchema(() => z.number().int().nonnegative()),
  ...browserScreencastIceCandidateBaseFields,
} as const;

/** One candidate as it rides `sdpAnswer.candidates`. */
const browserScreencastBatchedIceCandidateSchema = lazySchema(() =>
  z.object(browserScreencastIceCandidateBaseFields).strict(),
);
export type BrowserScreencastBatchedIceCandidate = z.infer<
  typeof browserScreencastBatchedIceCandidateSchema
>;

/**
 * One ICE server the client should configure its `RTCPeerConnection` with,
 * mirroring the browser's `RTCIceServer`. The host mints these (short-TTL
 * TURN credentials) and stamps them on the offer, so both ends of a round
 * negotiate against the SAME set. Additive with a `[]` default: an older host
 * sends nothing and the client keeps its STUN-only fallback.
 */
export const browserScreencastIceServerSchema = lazySchema(() =>
  z
    .object({
      urls: z.array(z.string().max(2_048)).max(16),
      username: z.string().nullable(),
      credential: z.string().nullable(),
    })
    .strict(),
);
export type BrowserScreencastIceServer = z.infer<
  typeof browserScreencastIceServerSchema
>;

/**
 * The STUN-only fallback both ends use when no TURN set was minted - a public
 * server, so it is a literal rather than configuration. One constant because
 * host and viewer must fall back to the SAME server or they gather against
 * different pools.
 */
export const BROWSER_SCREENCAST_STUN_URL = "stun:stun.l.google.com:19302";

const browserScreencastAgentCursorTypeSchema = lazySchema(() =>
  z.enum(["move", "down", "up"]),
);
export type BrowserScreencastAgentCursorType = z.infer<
  typeof browserScreencastAgentCursorTypeSchema
>;

const browserScreencastCaptureModeSchema = lazySchema(() =>
  z.enum(["jpeg", "video"]),
);
export type BrowserScreencastCaptureMode = z.infer<
  typeof browserScreencastCaptureModeSchema
>;

/**
 * Why a viewer gave up on a video-plane round. Closed, because the host reads
 * these to decide whether to turn the JPEG pump back on and traces them as a
 * fixed vocabulary; anything variable rides `videoPlaneState.detail`.
 */
export const browserVideoPlaneFailureReasonSchema = lazySchema(() =>
  z.enum([
    "no-first-frame",
    "frames-stopped",
    "track-ended",
    "connection-closed",
    "connection-failed",
    "answer-failed",
  ]),
);
export type BrowserVideoPlaneFailureReason = z.infer<
  typeof browserVideoPlaneFailureReasonSchema
>;

const browserScreencastOfferSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sdpOffer"),
      ...textFrameFields,
      negotiationId: z.number().int().nonnegative(),
      sdp: z.string().max(1_048_576),
      iceServers: z.array(browserScreencastIceServerSchema).default([]),
    })
    .strict(),
);

const browserScreencastSharedServerFrameSchemas = [
  lazySchema(() =>
    z
      .object({
        kind: z.literal("started"),
        ...textFrameFields,
        frameWidth: z.number().int().positive(),
        frameHeight: z.number().int().positive(),
        deviceScaleFactor: z.number().positive(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("frame"),
        ...binaryFrameFields,
        sequence: z.number().int().nonnegative(),
        metadata: browserScreencastMetadataSchema,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("stalled"),
        ...textFrameFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("resized"),
        ...textFrameFields,
        frameWidth: z.number().int().positive(),
        frameHeight: z.number().int().positive(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("failed"),
        ...textFrameFields,
        reason: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("complete"),
        ...textFrameFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Answer to every `ping` on this contract, whichever transport carried
        // it. There is no plain `pong` arm: the stream transport answers a mux
        // `ping` itself, before any resolver sees the frame, and client-side it
        // delivers a pong upward only for an application `ping` it queued - so a
        // `pong` from here could never reach the sender. Carries no correlation
        // id because the prober keeps one ping in flight at a time.
        kind: z.literal("inputPong"),
        ...textFrameFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Control-plane RTT probe. Its own frame pair rather than
        // the `ping`/`pong` above, which neither end can use for this: the
        // stream transport answers a client `ping` before any resolver sees it,
        // and the pong it sends back is credited to the transport's own ping
        // queue - so a host-side prober can never observe its reply, and on this
        // contract nobody can both initiate a round trip and observe it. The viewer answers with `rttProbeAck` carrying the same
        // `probeId`, and reads `controlPlaneRttMs` - the host's smoothed
        // estimate at send time, null before the first completed probe - to size
        // its own deadlines off the same measurement.
        kind: z.literal("rttProbe"),
        ...textFrameFields,
        probeId: z.number().int().nonnegative(),
        controlPlaneRttMs: z.number().nonnegative().nullable(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("armed"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("revoked"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
        // `denied` answers a `preArm` the host refused because another viewer
        // holds control. Only a viewer that sent one can ever receive it, which
        // is why adding it to this enum cannot break an older client.
        cause: z.enum(["disarmed", "stolen", "denied"]),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // How far the host has consumed this arm epoch's input sequence. Sent
        // only for input that arrived over the MUX, coalesced, so it exists
        // exactly during the window where the client is waiting to
        // promote its pending DataChannel transport: once `lastSeq` covers the
        // last frame the client put on the mux, nothing can reorder against the
        // channel and the client promotes mid-arm.
        kind: z.literal("inputAck"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
        lastSeq: z.number().int().nonnegative(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("dialogOpened"),
        ...textFrameFields,
        generation: z.number().int().nonnegative(),
        type: z.enum(["alert", "beforeunload", "confirm", "prompt"]),
        message: z.string(),
        defaultValue: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("dialogSettled"),
        ...textFrameFields,
        generation: z.number().int().nonnegative(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("navState"),
        ...textFrameFields,
        ...browserNavStateSchema.shape,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("unsupportedInteraction"),
        ...textFrameFields,
        feature: browserScreencastUnsupportedFeatureSchema,
      })
      .strict(),
  ),
  browserScreencastOfferSchema,
  lazySchema(() =>
    z
      .object({
        kind: z.literal("iceCandidate"),
        ...textFrameFields,
        ...browserScreencastIceCandidateFields,
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        kind: z.literal("agentCursor"),
        ...textFrameFields,
        type: browserScreencastAgentCursorTypeSchema,
        // Normalized [0,1] to the viewport-epoch geometry, unclamped;
        // epoch minted by the host.
        epoch: z.number().int().nonnegative(),
        normalizedX: z.number(),
        normalizedY: z.number(),
        // Agent identity/context shown alongside the cursor overlay.
        label: z.string(),
      })
      .strict(),
  ),
  lazySchema(() =>
    z
      .object({
        // Which capture is running for this subscriber, and so what its input
        // correlates against: `jpeg` = frames are being pumped, correlate on the
        // presented frame; `video` = the JPEG cast is stopped for the video
        // plane, correlate on the viewport epoch. `video` is sent when the
        // attempt STARTS, not when a track goes live - the client shows its
        // connecting loader for that window and paints no stale frame.
        kind: z.literal("captureMode"),
        ...textFrameFields,
        mode: browserScreencastCaptureModeSchema,
      })
      .strict(),
  ),
] as const;

const browserViewportEpochV20Schema = lazySchema(() =>
  z
    .object({
      // The video plane's hit-testing token. A JPEG-plane tile correlates
      // input against the frame it painted (`castSequence`); a video-plane
      // tile has no such frame, so the host mints a viewport epoch from
      // `Page.getLayoutMetrics` and re-announces it whenever that geometry
      // changes. Input carrying a stale (or no) epoch is rejected, exactly
      // as input naming an unpresented frame is. Same counter as
      // `agentCursor.epoch`.
      kind: z.literal("viewportEpoch"),
      ...textFrameFields,
      epoch: z.number().int().nonnegative(),
    })
    .strict(),
);
export const browserScreencastServerFrameV20Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastSharedServerFrameSchemas,
    browserViewportEpochV20Schema,
  ]),
);
const browserScreencastViewportEpochSchema = lazySchema(() =>
  browserViewportEpochV20Schema.extend({
    // Absent on a 2.0 host; 2.1 hosts always supply logical capture geometry.
    logicalViewport: browserViewportGeometrySchema.nullable().default(null),
  }),
);

const browserCompositionAimSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("jpeg"),
        castSequence: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("video"),
        viewportEpoch: z.number().int().nonnegative(),
      })
      .strict(),
  ]),
);

const browserCompositionTargetFields = {
  // The route certifies the original document and editable. Aim is only
  // presentation correlation and cannot substitute for this authority.
  targetToken: lazySchema(() => z.string().min(1).max(256)),
  aim: browserCompositionAimSchema,
};

export const browserScreencastServerFrameV22Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastSharedServerFrameSchemas,
    browserScreencastViewportEpochSchema,
  ]),
);

const browserScreencastV23ServerSchemas = () =>
  [
    ...browserScreencastSharedServerFrameSchemas,
    browserScreencastViewportEpochSchema,
    z
      .object({
        kind: z.literal("compositionCapability"),
        ...textFrameFields,
        supported: z.boolean(),
        target: z.object(browserCompositionTargetFields).strict().nullable(),
      })
      .strict()
      .refine((frame) => frame.supported || frame.target === null, {
        path: ["target"],
        message: "An unsupported route cannot advertise a composition target.",
      }),
    z
      .object({
        kind: z.literal("compositionEnded"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
        compositionId: z.number().int().nonnegative(),
        targetToken: browserCompositionTargetFields.targetToken,
      })
      .strict(),
  ] as const;

export const browserScreencastServerFrameV23Schema = lazySchema(() =>
  z.discriminatedUnion("kind", browserScreencastV23ServerSchemas()),
);
const browserScreencastTextFocusReadySchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("textFocusReady"),
      ...textFrameFields,
      supported: z.boolean(),
    })
    .strict(),
);
const browserScreencastTextFocusV25Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("textFocus"),
      ...textFrameFields,
      armEpoch: z.number().int().nonnegative().nullable(),
      documentRevision: z.number().int().nonnegative(),
      settledTapId: z.number().int().nonnegative().nullable(),
      editable: z.boolean().nullable(),
    })
    .strict(),
);
const browserScreencastTextFieldSchemas = () =>
  [
    z
      .object({
        kind: z.literal("textFieldReady"),
        ...textFrameFields,
        supported: z.boolean(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("textField"),
        ...textFrameFields,
        ...browserFieldReaderSampleSchema.shape,
        appliedSeq: z.number().int().nonnegative(),
        /**
         * Set on the first sample after the host refused that edit. It has
         * dropped it and every later edit it held or receives, and accepts
         * next only `appliedSeq + 1`.
         */
        refusedSeq: z.number().int().positive().nullable(),
      })
      .strict(),
  ] as const;

export const browserScreencastServerFrameV25Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastV23ServerSchemas(),
    browserScreencastTextFocusReadySchema,
    browserScreencastTextFocusV25Schema,
  ]),
);
export const browserScreencastServerFrameV26Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastV23ServerSchemas(),
    browserScreencastTextFocusReadySchema,
    browserScreencastTextFocusV25Schema,
    ...browserScreencastTextFieldSchemas(),
  ]),
);
const browserScreencastV27ServerSchemas = () =>
  [
    ...browserScreencastV23ServerSchemas(),
    browserScreencastTextFocusReadySchema,
    browserScreencastTextFocusV25Schema
      .extend({
        /**
         * On a tap's own answer that found a field taking text (`settledTapId`
         * set, `editable` true): the hints that field asks for, read in the
         * same evaluate as its focus. `null` on every other report. No
         * `textField` sample read before an answer carrying hints follows it.
         */
        field: browserFieldHintsSchema.nullable(),
      })
      .strict(),
    ...browserScreencastTextFieldSchemas(),
  ] as const;

export const browserScreencastServerFrameV27Schema = lazySchema(() =>
  z.discriminatedUnion("kind", browserScreencastV27ServerSchemas()),
);

/**
 * The longest clipboard text on the wire: a copy's answer (`clipboardText`)
 * and a paste's text (`touchMenuAction`). It is a bound against memory and
 * abuse, never a transport limit: above it the host answers a copy with
 * `null` and the app sends no paste. Counted as the schema counts, in string
 * length (UTF-16 code units). The worst case on the wire is 6 bytes per unit
 * (a `\u00XX` escape in the frame's JSON), 48 MiB; ordinary text is 1 to 3.
 *
 * - The mux carries that whole: it splits every logical message into chunk
 *   frames of `BULK_CHUNK_SIZE_BYTES` (64 KiB, `host-transport/chunking.ts:75`)
 *   under the relay's 1 MiB `MAX_MUX_FRAME_BYTES` (`host-transport/mux.ts:52`),
 *   and reassembles up to `MAX_MUX_MESSAGE_BYTES` (512 MiB, `mux.ts:91`).
 * - The `input-reliable` data channel carries only 262,144 bytes per message:
 *   the SCTP `max-message-size` Chromium offers and negotiates (measured in
 *   Chrome 153; neither peer sets one). The bound is not lowered to fit it: a
 *   frame larger than one channel message never goes on the channel and
 *   rides the socket instead, in order with the input around it.
 */

// The page view a 2.8 touch frame describes: the viewport epoch whose geometry
// its rects and points are measured in, and the document it read them from
// (`textFocus.documentRevision`'s counter). A viewer drops a frame naming a
// view or document it no longer shows, as the host refuses input aimed at one.
// Rects and points are viewport DIP, the page's (position - visual viewport
// offset) x page scale; the viewer applies its own paint scale, as it does to
// field rects.
const browserScreencastTouchViewFields = {
  viewportEpoch: lazySchema(() => z.number().int().nonnegative()),
  documentRevision: lazySchema(() => z.number().int().nonnegative()),
};

export const browserScreencastServerFrameV28Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastV27ServerSchemas(),
    z
      .object({
        // A long press the page did not cancel with `contextmenu`: `rect` is
        // the pressed element's box; `href` and `linkText` are set on a link,
        // `src` on an image. `null` clears the menu, stamped and dropped when
        // stale like any other.
        kind: z.literal("touchContextMenu"),
        ...textFrameFields,
        ...browserScreencastTouchViewFields,
        menu: z
          .object({
            target: z.enum(["link", "image", "text", "editable"]),
            href: z.string().nullable(),
            linkText: z.string().nullable(),
            src: z.string().nullable(),
            rect: browserFieldRectSchema,
          })
          .strict()
          .nullable(),
      })
      .strict(),
    z
      .object({
        // The page's selection as the viewer draws its handles: each end's
        // caret box. Resent on scroll and zoom, at most once per frame;
        // `null` clears the handles.
        kind: z.literal("touchSelection"),
        ...textFrameFields,
        ...browserScreencastTouchViewFields,
        selection: z
          .object({
            start: browserFieldRectSchema,
            end: browserFieldRectSchema,
            editable: z.boolean(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    z
      .object({
        // Drives the viewer's drag shadow for a link or image dragged after
        // its context menu opened; (`x`, `y`) is the finger.
        kind: z.literal("touchDrag"),
        ...textFrameFields,
        ...browserScreencastTouchViewFields,
        phase: z.enum(["start", "move", "end"]),
        target: z.enum(["link", "image"]),
        label: z.string().nullable(),
        src: z.string().nullable(),
        x: z.number(),
        y: z.number(),
      })
      .strict(),
    z
      .object({
        // Exactly one answer, to that viewer only, for every `copy`, `cut`,
        // `copyLinkAddress`, `copyLinkText` and `copyImageAddress` a 2.8
        // viewer sends: the action's own `armEpoch` and `seq`, and the text
        // for its clipboard, or `null` when nothing was copied (nothing
        // selected, the page edit failed, or the action was refused).
        kind: z.literal("clipboardText"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
        seq: z.number().int().nonnegative(),
        text: z.string().max(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH).nullable(),
      })
      .strict(),
  ]),
);
/**
 * Names the first picture of a page, so a viewer can tell it from the pictures
 * of the page before that are still on their way. Every epoch published while
 * a video round lives ends in a mark, a mark without a timestamp, or a newer
 * epoch.
 */
const browserScreencastServerFrameV214Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastServerFrameV28Schema.options,
    z
      .object({
        kind: z.literal("videoMark"),
        ...textFrameFields,
        epoch: z.number().int().nonnegative(),
        negotiationId: z.number().int().nonnegative(),
        // The RTP timestamp of the first picture of `epoch` in this round.
        // `null`: the host cannot name one, and the viewer decides alone.
        rtpTimestamp: z.number().int().min(0).max(0xffff_ffff).nullable(),
      })
      .strict(),
  ]),
);
/** A replacement is scoped to one open stream and exactly one pair of rounds. */
function relayHandoffFrame<
  Kind extends "relayReady" | "relayCommit" | "relayPromoted" | "relayCancel",
>(kind: Kind) {
  return z
    .object({
      kind: z.literal(kind),
      ...textFrameFields,
      negotiationId: z.number().int().nonnegative(),
      replacesNegotiationId: z.number().int().nonnegative(),
    })
    .strict();
}

const relayCommitSchema = lazySchema(() => relayHandoffFrame("relayCommit"));

const browserScreencastServerFrameV215Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserScreencastOfferSchema.extend({
      // Only for a planned relay change. Keep displaying the named peer.
      replacesNegotiationId: z.number().int().nonnegative().optional(),
    }),
    ...withoutArms(browserScreencastServerFrameV214Schema.options, [
      browserScreencastOfferSchema,
    ]),
    relayCommitSchema.extend({
      // Remaining overlap before the serving relay's last-call margin.
      catchUpMs: z.number().int().min(0).max(45_000),
    }),
    relayHandoffFrame("relayCancel"),
  ]),
);
const videoEpoch = lazySchema(() =>
  browserScreencastViewportEpochSchema.extend({
    touchPictures: z.literal("video").optional(),
  }),
);
const browserScreencastServerFrameV216Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    videoEpoch,
    ...withoutArms(browserScreencastServerFrameV215Schema.options, [
      browserScreencastViewportEpochSchema,
    ]),
  ]),
);
const browserScreencastControlIdentitySchema = {
  armEpoch: lazySchema(() => z.number().int().nonnegative()),
  seq: lazySchema(() => z.number().int().nonnegative()),
};

const typingPictureIdentity = {
  ...browserScreencastControlIdentitySchema,
  segment: lazySchema(() => z.number().int().positive()),
  negotiationId: lazySchema(() => z.number().int().nonnegative()),
};
export const browserScreencastServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    videoEpoch.extend({ typingPictures: z.literal("video").optional() }),
    resizedEmbedsSchema,
    ...withoutArms(browserScreencastServerFrameV216Schema.options, [
      videoEpoch,
    ]),

    z
      .object({
        kind: z.literal("typingPictureRequest"),
        ...textFrameFields,
        ...typingPictureIdentity,
      })
      .strict(),
    z
      .object({
        // The original stream alone learns which input the page guard stopped.
        kind: z.literal("typingRefused"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
      })
      .strict(),
  ]),
);
export type BrowserScreencastServerFrame = z.infer<
  typeof browserScreencastServerFrameSchema
>;

const browserScreencastPointerTypeSchema = lazySchema(() =>
  z.enum(["move", "down", "up", "wheel"]),
);
export type BrowserScreencastPointerType = z.infer<
  typeof browserScreencastTouchPointerSchema
>["type"];

const browserScreencastPointerButtonSchema = lazySchema(() =>
  z.enum(["none", "left", "middle", "right", "back", "forward"]),
);
export type BrowserScreencastPointerButton = z.infer<
  typeof browserScreencastPointerButtonSchema
>;

const browserScreencastKeyboardTypeSchema = lazySchema(() =>
  z.enum(["rawKeyDown", "keyUp", "char"]),
);

const browserScreencastKeyboardV21Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("keyboard"),
      ...textFrameFields,
      ...browserScreencastControlIdentitySchema,
      type: browserScreencastKeyboardTypeSchema,
      code: z.string(),
      key: z.string(),
      modifiers: z.number().int().min(0).max(15),
      // DOM event.repeat.
      autoRepeat: z.boolean(),
    })
    .strict(),
);

const browserScreencastInsertTextV21Schema = lazySchema(() =>
  z
    .object({
      kind: z.literal("insertText"),
      ...textFrameFields,
      ...browserScreencastControlIdentitySchema,
      text: z.string(),
    })
    .strict(),
);

const browserScreencastPointerSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("pointer"),
      ...textFrameFields,
      ...browserScreencastControlIdentitySchema,
      type: browserScreencastPointerTypeSchema,
      // Exactly one correlation token is set, per display plane: JPEG tiles
      // name the painted frame, video tiles name the host's viewport epoch
      // (see the `viewportEpoch` server frame). Neither set is unmappable
      // and the host rejects it.
      castSequence: z.number().int().nonnegative().nullable().default(null),
      viewportEpoch: z.number().int().nonnegative().nullable().default(null),
      normalizedX: z.number(),
      normalizedY: z.number(),
      button: browserScreencastPointerButtonSchema,
      buttons: z.number().int().min(0).max(31),
      modifiers: z.number().int().min(0).max(15),
      // Local click tracker; 0 for move/wheel.
      clickCount: z.number().int().min(0).max(8),
      deltaX: z.number(),
      deltaY: z.number(),
    })
    .strict(),
);

const browserScreencastFocusPointerSchema = lazySchema(() =>
  browserScreencastPointerSchema.extend({
    focusTapId: z.number().int().nonnegative().optional(),
  }),
);

type ScreencastPointerSchema =
  | typeof browserScreencastPointerSchema
  | typeof browserScreencastFocusPointerSchema
  | typeof browserScreencastTouchPointerSchema;

const browserScreencastArmSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("arm"),
      ...textFrameFields,
      armEpoch: z.number().int().nonnegative(),
    })
    .strict(),
);

const browserScreencastResumeArmSchema = lazySchema(() =>
  browserScreencastArmSchema.extend({
    // Only a still-focused mirrored control reconnecting after stream loss
    // requests continuity; the host validates ownership and both tokens.
    resumeField: z
      .object({
        documentToken: z.string().min(1).max(256),
        targetToken: z.string().min(1).max(256),
      })
      .strict()
      .optional(),
  }),
);

const browserScreencastPinchArmSchema = lazySchema(() =>
  browserScreencastResumeArmSchema.extend({
    // The smallest distance between two fingers, in CSS px of the viewer's
    // screen, at which the viewer's own browser still zooms a pinch. Left out
    // by a viewer with no touch screen.
    pinchMinSpan: z.number().positive().max(10000).optional(),
  }),
);

type ScreencastArmSchema =
  | typeof browserScreencastArmSchema
  | typeof browserScreencastResumeArmSchema;

const browserScreencastOtherClientFrameSchemas = <
  Pointer extends ScreencastPointerSchema,
  Arm extends ScreencastArmSchema,
>(
  pointer: Pointer,
  arm: Arm,
) =>
  [
    z
      .object({
        kind: z.literal("ack"),
        ...textFrameFields,
        sequence: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("viewport"),
        ...textFrameFields,
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        dpr: z.number().finite().positive(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("ping"),
        ...textFrameFields,
      })
      .strict(),
    arm,
    z
      .object({
        // A speculative claim raised on hover, so the host has the
        // dispatcher live before the click that needs it. Its own kind rather
        // than a flag on `arm` because the AUTHORIZATION differs: this one is
        // refused (`revoked`, cause `denied`) when another viewer holds control.
        // An `arm` claims a tab nobody has taken control of through input; from
        // an owner that has, the claimant takes it with its first input - a
        // scroll, press, key or text, anything but a hover. Same epoch
        // counter, same ordering, same registry - only the taking is withheld.
        kind: z.literal("preArm"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("disarm"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
      })
      .strict(),
    pointer,
    z
      .object({
        kind: z.literal("navigate"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        url: z.string().max(2048),
      })
      .strict(),
    z
      .object({
        kind: z.literal("goBack"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("goForward"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("reload"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("dialogResponse"),
        ...textFrameFields,
        armEpoch: z.number().int().nonnegative(),
        generation: z.number().int().nonnegative(),
        accept: z.boolean(),
        promptText: z.string().nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("sdpAnswer"),
        ...textFrameFields,
        negotiationId: z.number().int().nonnegative(),
        sdp: z.string().max(1_048_576),
        // Local candidates gathered before the answer shipped, batched here
        // instead of one `iceCandidate` frame each. `.default([])` - additive,
        // and `browser.screencast` is not in the released baseline - so an
        // older client that sends none still parses.
        candidates: z
          .array(browserScreencastBatchedIceCandidateSchema)
          .max(256)
          .default([]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("iceCandidate"),
        ...textFrameFields,
        ...browserScreencastIceCandidateFields,
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoPlaneState"),
        ...textFrameFields,
        // Lets the host ignore a "failed" from a negotiation round it already
        // abandoned (a retry started a new, higher negotiationId).
        negotiationId: z.number().int().nonnegative(),
        // "live" = first decoded video frame; "failed" = track death/timeout.
        state: z.enum(["live", "failed"]),
        reason: browserVideoPlaneFailureReasonSchema.nullable(),
        // Free-form context for the one code that has any (`answer-failed`
        // carries the SDP error's text). Never parsed - it exists so the closed
        // vocabulary above does not cost the host its diagnostics.
        // `.default(null)` so an older client's frame still parses.
        detail: z.string().max(256).nullable().default(null),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoStats"),
        ...textFrameFields,
        // Receive-side WebRTC getStats + client-observed timing; the trace log
        // consumes this raw (semantics beyond the shape are out of scope here).
        negotiationId: z.number().int().nonnegative(),
        framesDecoded: z.number().int().nonnegative(),
        framesDropped: z.number().int().nonnegative(),
        packetsLost: z.number().int().nonnegative(),
        jitterMs: z.number().nonnegative(),
        roundTripTimeMs: z.number().nonnegative(),
        // True capture-to-paint, median over the sampling window: WebRTC's
        // Absolute Capture Time extension puts the SENDER's capture instant on
        // the frame, and `requestVideoFrameCallback` metadata surfaces it as
        // `captureTime` in the receiver's own clock domain, so
        // `expectedDisplayTime - captureTime` needs no host stamp of its own.
        // Null whenever the extension was not negotiated (it is a default, not
        // a guarantee) or the WebView has no per-frame callback at all.
        glassToGlassMs: z.number().nonnegative().nullable(),
        // The same measurement's tail, and its two halves - `receiveTime` splits
        // capture-to-paint into "how long the network held the frame" and "how
        // long this client took to decode and composite it", which is the whole
        // difference between a path problem and a client problem. Additive:
        // `.default(null)` so an older client's frame still parses.
        glassToGlassP95Ms: z.number().nonnegative().nullable().default(null),
        networkPlusJitterMs: z.number().nonnegative().nullable().default(null),
        decodeCompositeMs: z.number().nonnegative().nullable().default(null),
        // Round trip of one `ping` sent on the `input-reliable` DataChannel: up
        // the DataChannel, back over the mux as `inputPong`. Deliberately
        // asymmetric - that IS the human input path's shape, and the uplink
        // half is the leg deadlines are derived from. Null until a ping has
        // completed.
        dataChannelRttMs: z.number().nonnegative().nullable().default(null),
        // getStats() candidate-pair `candidateType` of the active receive
        // path (only observable receiver-side) - the "ICE path taken" metric.
        // Closed vocabulary: telemetry carries no free text.
        iceCandidatePairType:
          browserScreencastIcePairTypeSchema.catch("unknown"),
      })
      .strict(),
    z
      .object({
        // Reply to the host's `rttProbe`, sent as soon as the viewer sees it.
        // Carries nothing of its own: the host times the round trip and the
        // probe frame carries the result back.
        kind: z.literal("rttProbeAck"),
        ...textFrameFields,
        probeId: z.number().int().nonnegative(),
      })
      .strict(),
  ] as const;

export const browserScreencastClientFrameV21Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastOtherClientFrameSchemas(
      browserScreencastPointerSchema,
      browserScreencastArmSchema,
    ),
    browserScreencastKeyboardV21Schema,
    browserScreencastInsertTextV21Schema,
  ]),
);

// Input typed on a JPEG names what the viewer painted, and explicit null
// means it had no painted frame. Input typed on the video plane names
// nothing, whichever plane the viewer shows by the time it is sent.
const browserScreencastTypedCastSequenceSchema = lazySchema(() =>
  z.number().int().nonnegative().nullable().optional(),
);
const browserScreencastStampedKeyboardSchema = lazySchema(() =>
  browserScreencastKeyboardV21Schema
    .extend({ castSequence: browserScreencastTypedCastSequenceSchema })
    .refine(
      (frame) => frame.type !== "keyUp" || frame.castSequence === undefined,
      {
        path: ["castSequence"],
        message: "A key release follows its press and does not name a frame.",
      },
    ),
);

const browserScreencastStampedClientFrameSchemas = <
  Pointer extends ScreencastPointerSchema,
  Arm extends ScreencastArmSchema,
>(
  pointer: Pointer,
  arm: Arm,
) =>
  [
    ...browserScreencastOtherClientFrameSchemas(pointer, arm),
    browserScreencastStampedKeyboardSchema,
    browserScreencastInsertTextV21Schema.extend({
      castSequence: browserScreencastTypedCastSequenceSchema,
    }),
  ] as const;

export const browserScreencastClientFrameV22Schema = lazySchema(() =>
  z.discriminatedUnion(
    "kind",
    browserScreencastStampedClientFrameSchemas(
      browserScreencastPointerSchema,
      browserScreencastArmSchema,
    ),
  ),
);

const browserScreencastV23ClientSchemas = <
  Pointer extends ScreencastPointerSchema,
  Arm extends ScreencastArmSchema,
>(
  pointer: Pointer,
  arm: Arm,
) =>
  [
    ...browserScreencastStampedClientFrameSchemas(pointer, arm),
    z
      .object({
        kind: z.literal("composition"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        ...browserCompositionTargetFields,
        compositionId: z.number().int().nonnegative(),
        operation: browserCompositionOperationSchema,
      })
      .strict(),
  ] as const;

export const browserScreencastClientFrameV23Schema = lazySchema(() =>
  z.discriminatedUnion(
    "kind",
    browserScreencastV23ClientSchemas(
      browserScreencastPointerSchema,
      browserScreencastArmSchema,
    ),
  ),
);
export const browserScreencastClientFrameV25Schema = lazySchema(() =>
  z.discriminatedUnion(
    "kind",
    browserScreencastV23ClientSchemas(
      browserScreencastFocusPointerSchema,
      browserScreencastArmSchema,
    ),
  ),
);
const browserScreencastTouchPointerSchema = lazySchema(() =>
  browserScreencastFocusPointerSchema
    .extend({
      type: z.enum([
        "touchStart",
        "touchMove",
        "touchEnd",
        "touchCancel",
        "down",
        "up",
        "move",
        "wheel",
      ]),
      touchId: z.number().int().nonnegative().optional(),
      clientTimeMs: z.number().optional(),
    })
    .refine(
      (frame) =>
        !frame.type.startsWith("touch") ||
        (frame.touchId !== undefined && frame.clientTimeMs !== undefined),
      { message: "Touch input requires touchId and clientTimeMs." },
    ),
);
const browserScreencastGroupedTouchPointerSchema = lazySchema(() =>
  browserScreencastTouchPointerSchema
    .safeExtend({
      // Another finger's move of the same browser event follows this frame.
      moreTouches: z.boolean().optional(),
    })
    .refine(
      (frame) => frame.moreTouches === undefined || frame.type === "touchMove",
      {
        path: ["moreTouches"],
        message: "Only a touch move says another finger's move follows.",
      },
    ),
);
const browserScreencastV26ClientSchemas = () =>
  [
    ...browserScreencastV23ClientSchemas(
      browserScreencastTouchPointerSchema,
      browserScreencastResumeArmSchema,
    ),
    z
      .object({
        kind: z.literal("textEdit"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        editSeq: z.number().int().positive(),
        documentToken: z.string(),
        targetToken: z.string(),
        deleteBefore: z.number().int().nonnegative(),
        deleteAfter: z.number().int().nonnegative(),
        replaceComposing: z.boolean(),
        text: z.string().max(BROWSER_TEXT_EDIT_LIMIT),
        composing: z.boolean(),
        expectedSelection: browserTextEditSelectionSchema.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("textSelect"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        editSeq: z.number().int().positive(),
        documentToken: z.string(),
        targetToken: z.string(),
        selectionStart: z.number().int().nonnegative(),
        selectionEnd: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("textRead"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        editSeq: z.number().int().positive(),
        documentToken: z.string(),
        targetToken: z.string(),
      })
      .strict(),
  ] as const;

export const browserScreencastClientFrameV26Schema = lazySchema(() =>
  z.discriminatedUnion("kind", browserScreencastV26ClientSchemas()),
);

/** The frozen `browser.screencast` client line, `@2.8` and `@2.9`. */
const browserScreencastClientFrameV28Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastV26ClientSchemas(),
    z
      .object({
        // The finger moving one selection handle; the host moves that end of
        // the page's selection there. `phase` bounds the drag: `start` as the
        // finger lands on the handle (the host records the finger's offset to
        // the caret and the selection's fixed end), `move` as it moves, `end`
        // as it lifts. A `move` or `end` with no `start` seen is dropped. The
        // point is aimed as a pointer frame's is: normalized against the
        // painted frame (`castSequence`) or the viewport epoch
        // (`viewportEpoch`), exactly one of them, so the host maps it through
        // that view's geometry and refuses it once the page has left that
        // view.
        kind: z.literal("touchSelectionHandle"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        which: z.enum(["start", "end"]),
        phase: z.enum(["start", "move", "end"]),
        castSequence: z.number().int().nonnegative().nullable(),
        viewportEpoch: z.number().int().nonnegative().nullable(),
        normalizedX: z.number(),
        normalizedY: z.number(),
      })
      .strict()
      .refine(
        (frame) =>
          (frame.castSequence === null) !== (frame.viewportEpoch === null),
        {
          path: ["castSequence"],
          message: "A handle names exactly one view: a frame or an epoch.",
        },
      ),
    z
      .object({
        // A press on the touch menu or selection bar, or the phone's Back
        // dismissing the selection (`clearSelection`: the page collapses it as
        // a tap elsewhere would). `openLink` activates the element the menu
        // was raised for, as a tap on it would, wherever the page has moved
        // it since. Only `paste` carries `text`, read from the viewer's own
        // clipboard.
        kind: z.literal("touchMenuAction"),
        ...textFrameFields,
        ...browserScreencastControlIdentitySchema,
        action: browserTouchMenuActionSchema,
        text: z.string().max(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH).nullable(),
      })
      .strict()
      .refine((frame) => (frame.action === "paste") === (frame.text !== null), {
        path: ["text"],
        message: "Only a paste carries text, and a paste always does.",
      }),
  ]),
);

/**
 * The frozen `@2.10` client line: 2.8's, with an `arm` that may carry
 * `pinchMinSpan` and a touch move that may carry `moreTouches`.
 */
const browserScreencastClientFrameV210Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserScreencastPinchArmSchema,
    browserScreencastGroupedTouchPointerSchema,
    ...withoutArms(browserScreencastClientFrameV28Schema.options, [
      browserScreencastResumeArmSchema,
      browserScreencastTouchPointerSchema,
    ]),
  ]),
);

const browserScreencastNumberedKeyboardSchema = lazySchema(() =>
  browserScreencastStampedKeyboardSchema
    .safeExtend({
      // The `editSeq` of the `textRead` that follows this key, on a key sent
      // while an earlier field operation is unanswered.
      editSeq: z.number().int().positive().optional(),
    })
    .refine((frame) => frame.type !== "keyUp" || frame.editSeq === undefined, {
      path: ["editSeq"],
      message: "A key release follows its press and carries no number.",
    }),
);

/** 2.10's frames, with a key that may carry `editSeq`. */
const browserScreencastClientFrameV211Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserScreencastNumberedKeyboardSchema,
    ...withoutArms(browserScreencastClientFrameV210Schema.options, [
      browserScreencastStampedKeyboardSchema,
    ]),
  ]),
);
/** The frozen 2.12–2.14 client line: 2.11's, and the viewer's request for a `videoMark`. */
const browserScreencastClientFrameV214Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastClientFrameV211Schema.options,
    z
      .object({
        // The viewer waits for the mark of the epoch it holds and may have
        // missed it: it was hidden, or its transport was replaced. The host
        // answers with a mark of a newer picture, or with its newer epoch.
        kind: z.literal("videoMarkNeeded"),
        ...textFrameFields,
        epoch: z.number().int().nonnegative(),
        negotiationId: z.number().int().nonnegative(),
      })
      .strict(),
  ]),
);
const browserScreencastClientFrameV215Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastClientFrameV214Schema.options,
    relayHandoffFrame("relayReady"),
    relayHandoffFrame("relayPromoted"),
    relayHandoffFrame("relayCancel"),
  ]),
);
/** Two JPEG images in the binary companion. The original start owns its
 * sequence. This message neither advances nor acknowledges that sequence. */
export const BROWSER_TOUCH_PICTURE_LIMIT = 40_000;
export const browserTouchPictureSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("touchPicture"),
      hasBinaryPayload: z.literal(true),
      armEpoch: z.number().int().nonnegative(),
      startSeq: z.number().int().nonnegative(),
      touchId: z.number().int().nonnegative(),
      negotiationId: z.number().int().nonnegative().nullable(),
      displayHeight: z.number().positive().max(32768),
      stripBytes: z.number().int().positive().lt(BROWSER_TOUCH_PICTURE_LIMIT),
    })
    .strict(),
);
export type BrowserTouchPicture = z.infer<typeof browserTouchPictureSchema>;
const browserScreencastClientFrameV216Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...browserScreencastClientFrameV215Schema.options,
    browserTouchPictureSchema,
  ]),
);
export const browserTypingPictureSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("typingPicture"),
      hasBinaryPayload: z.literal(true),
      ...typingPictureIdentity,
    })
    .strict(),
);
export type BrowserTypingPicture = z.infer<typeof browserTypingPictureSchema>;
export const browserScreencastClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserTypingPictureSchema,
    browserScreencastGroupedTouchPointerSchema.safeExtend({
      resize: z
        .object({
          revision: z.number().int().nonnegative(),
          elapsedMs: z.number().nonnegative(),
        })
        .strict()
        .optional(),
    }),
    ...withoutArms(browserScreencastClientFrameV216Schema.options, [
      browserScreencastGroupedTouchPointerSchema,
      browserScreencastNumberedKeyboardSchema,
    ]),

    browserScreencastNumberedKeyboardSchema
      .safeExtend({
        typing: z
          .object({
            segment: typingPictureIdentity.segment,
            negotiationId: typingPictureIdentity.negotiationId,
            documentToken: z.string().min(1).max(512),
            targetToken: z.string().min(1).max(512),
          })
          .strict()
          .optional(),
      })
      .refine(
        (f) =>
          !f.typing ||
          ((f.type === "rawKeyDown" || f.type === "char") &&
            f.castSequence === undefined &&
            (f.modifiers & ~8) === 0 &&
            (f.key.length === 1 || f.key === "Enter")),
      ),
  ]),
);
export type BrowserScreencastClientFrame = z.infer<
  typeof browserScreencastClientFrameSchema
>;

export function projectBrowserScreencastClientFrameToV21(
  frame: BrowserScreencastClientFrame,
): BrowserScreencastClientFrame {
  if (
    (frame.kind !== "keyboard" && frame.kind !== "insertText") ||
    !("castSequence" in frame)
  ) {
    return frame;
  }
  const { castSequence: _castSequence, ...legacy } = frame;
  return legacy;
}

/** The live screencast line; `@1.0` is frozen in `contracts-v1.ts`. */
export const browserScreencastV20 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 0 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV20Schema,
  clientFrameSchema: browserScreencastClientFrameV21Schema,
});

/** Exact logical capture geometry, independent of physical video padding. */
export const browserScreencastV21 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 1 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV22Schema,
  clientFrameSchema: browserScreencastClientFrameV21Schema,
});

/** Typed input is correlated to the JPEG the viewer actually presented. */
export const browserScreencastV22 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 2 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV22Schema,
  clientFrameSchema: browserScreencastClientFrameV22Schema,
});

/** Marked text on routes that attest the original editable. */
export const browserScreencastV23 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 3 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV23Schema,
  clientFrameSchema: browserScreencastClientFrameV23Schema,
});

export const browserScreencastV24 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 4 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV25Schema,
  clientFrameSchema: browserScreencastClientFrameV25Schema,
});

/**
 * Marks viewers that understand explicit `reopenTabHere` (`browser.sessions@2.5`):
 * viewers below 2.5 get automatic headless reopen on remote desktop tabs instead
 * of "native elsewhere". Same wire frame shapes as 2.4.
 */
export const browserScreencastV25 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: { major: 2, minor: 5 } as const,
  openRequestSchema: browserScreencastOpenRequestV25Schema,
  serverFrameSchema: browserScreencastServerFrameV25Schema,
  clientFrameSchema: browserScreencastClientFrameV25Schema,
});

export const BROWSER_SCREENCAST_NATIVE_INPUT_MINOR = 6;
export const browserScreencastV26 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV26Schema,
  clientFrameSchema: browserScreencastClientFrameV26Schema,
});

/** From 2.7 a tap's own `textFocus` answer carries its field's hints (`field`). */
export const BROWSER_SCREENCAST_FIELD_HINTS_MINOR = 7;
export const browserScreencastV27 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_FIELD_HINTS_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV27Schema,
  clientFrameSchema: browserScreencastClientFrameV26Schema,
});

/**
 * From 2.8 a phone's long press, selection, drag and copy reach the viewer
 * (`touchContextMenu`, `touchSelection`, `touchDrag`, `clipboardText`) and the
 * viewer answers them (`touchSelectionHandle`, `touchMenuAction`). A 2.7 peer
 * sends and receives none of them.
 */
export const BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR = 8;
export const browserScreencastV28 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV28Schema,
  clientFrameSchema: browserScreencastClientFrameV28Schema,
});

/**
 * From 2.9 the host reads a native contact's frames off the video plane's
 * `input-reliable` channel as it reads them off the stream: the copy that
 * arrives first under its arm and sequence is taken, the other is stale. A
 * viewer may then send each touch frame there too, beside its stream copy. A
 * 2.8 host drops a touch frame that comes by a channel, and cancels the
 * gesture of a move that arrives there first. The frames are 2.8's.
 */
export const BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR = 9;
export const browserScreencastV29 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV28Schema,
  clientFrameSchema: browserScreencastClientFrameV28Schema,
});

/**
 * From 2.10 an `arm` may say how near two fingers come before the viewer's own
 * browser stops zooming a pinch (`pinchMinSpan`), and the host widens the
 * fingers it gives the page to match. A touch move may say that another
 * finger's move of the same browser event follows it (`moreTouches`), and the
 * host gives the page both as one. A 2.9 host's strict frames reject either
 * key, so a viewer sends them only at a negotiated 2.10. The other frames are
 * 2.9's.
 */
export const BROWSER_SCREENCAST_PINCH_SPAN_MINOR = 10;
export const browserScreencastV210 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV28Schema,
  clientFrameSchema: browserScreencastClientFrameV210Schema,
});

/**
 * From 2.11 a letter may leave while the field operations before it are
 * unanswered: its `rawKeyDown` and `char` carry the `editSeq` of the
 * `textRead` behind them, and the host drops one that is not the next
 * operation it expects, so a letter typed for a field the page has left
 * cannot land in another. A 2.10 host's strict frames reject the key, so a
 * viewer sends it only at a negotiated 2.11. The other frames are 2.10's.
 */
export const BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR = 11;
export const browserScreencastV211 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV28Schema,
  clientFrameSchema: browserScreencastClientFrameV211Schema,
});

/**
 * From 2.12 the host names the first picture of each page (`videoMark`), and
 * a viewer that may have missed it asks again (`videoMarkNeeded`). Both sides'
 * strict frames reject the new kinds before 2.12, so neither sends its own
 * below a negotiated 2.12. The other frames are 2.11's.
 */
export const BROWSER_SCREENCAST_VIDEO_MARK_MINOR = 12;
export const browserScreencastV212 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV214Schema,
  clientFrameSchema: browserScreencastClientFrameV214Schema,
});

/**
 * From 2.13 a viewer's live connection takes the servers of a re-offer
 * (`sdpOffer.iceServers`), so the host can renew the relay's credentials on it.
 * A 2.12 viewer keeps the servers of its first offer and needs a new round.
 * The frames are 2.12's.
 */
export const BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR = 13;
export const browserScreencastV213 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV214Schema,
  clientFrameSchema: browserScreencastClientFrameV214Schema,
});

/**
 * From 2.14 the host queues long typing for every tab, one shown in the
 * desktop app included, so a viewer may let more letters go unanswered. An
 * older host drops what is over 32 waiting steps, and tells nobody. The frames
 * are 2.13's.
 */
export const BROWSER_SCREENCAST_LONG_TYPING_MINOR = 14;
export const browserScreencastV214 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_LONG_TYPING_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV214Schema,
  clientFrameSchema: browserScreencastClientFrameV214Schema,
});

/**
 * The viewer switches input to the ordered stream before relayReady.
 * The host admits the new input path before relayCommit and retires the
 * old peer only after relayPromoted. Either side can cancel preparation.
 */
export const BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR = 15;
export const browserScreencastV215 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV215Schema,
  clientFrameSchema: browserScreencastClientFrameV215Schema,
});

export const BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR = 16;
export const browserScreencastV216 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameV216Schema,
  clientFrameSchema: browserScreencastClientFrameV216Schema,
});

/** A host can report a character it refused before dispatch to the page. */
export const BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR = 17;
export const BROWSER_SCREENCAST_RESIZED_EMBEDS_MINOR = 17;
export const browserScreencastV217 = defineStreamRpcContract({
  method: "browser.screencast",
  schemaVersion: {
    major: 2,
    minor: BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  } as const,
  openRequestSchema: browserScreencastOpenRequestSchema,
  serverFrameSchema: browserScreencastServerFrameSchema,
  clientFrameSchema: browserScreencastClientFrameSchema,
});
