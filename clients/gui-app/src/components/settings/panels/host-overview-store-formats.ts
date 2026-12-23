import {
  NO_CHAT_STORE,
  resolveHostStoreFormats,
  storeFloorApplicability,
  storeFloorClearedByFormats,
  taskStoreFloorBlock,
  taskStoreFormatReadBy,
  type HostStoreFormats,
  type HostStoreFormatsKnowledge,
} from "@traycer/protocol/host/store-formats";
import type {
  HostStatusInstall,
  HostStatusStoreFormats,
} from "@traycer/protocol/host/status/index";
import type { HostUpdateStoreFloorRefusal } from "@traycer/protocol/host/maintenance/index";

/**
 * One availability rule for both the version picker and the summary action.
 * The RPC still re-surveys before dispatch: a cached status can explain an
 * offer, but cannot authorize placing older bytes over newly migrated data.
 */
export interface HostStoreFormatOffer {
  readonly version: string;
  readonly publishedFormats: HostStoreFormats | null;
  readonly runningVersion: string | null;
  readonly storeFormats: HostStatusStoreFormats | null;
  /**
   * The install record's provenance and the installed tree's own declaration
   * (`host.status@1.5`), or `null` for a peer that reported none: an older
   * host, or one with no install record at all.
   *
   * This is what lets the pre-check judge a row the way the CLI's commit tail
   * will. The CLI decides from BOTH install records' provenance whether a move
   * takes the version shortcut (`StoreFloorTargetIdentity`), and a desktop
   * provisions from its bundled archive - a `local-file` record under the
   * CLI's own version - so its first registry upgrade EVALUATES there. A
   * pre-check that only saw `runningVersion` called that upgrade unrestricted
   * and then met the CLI's refusal; with the record's provenance and the
   * sidecar's declaration it reaches the same verdict up front. `null` is
   * judged as a registry install, which is what every row was judged as
   * before the field existed.
   */
  readonly install: HostStatusInstall | null;
  /**
   * Whether the NEGOTIATED `host.update.install` carries the store-format
   * floor - the `@1.3` contract that added per-dispatch loss consent and the
   * typed refusal.
   *
   * Separate from "can this host downgrade at all", which is `@1.2`. Those two
   * minors are the whole finding: a host in between advertises downgrades and
   * has no floor behind them, so it neither surveys before installing nor has
   * anywhere to put the consent this page collects - the framework projects
   * `acceptStoreFormatLoss` away on the way down.
   */
  readonly installSupportsStoreFloor: boolean;
}

export interface HostStoreFormatRestriction {
  readonly kind:
    | "blocked"
    | "unknown"
    | "pending"
    | "failed"
    | "floor-unsupported";
  readonly reason: string;
  readonly detail: string | null;
  readonly confirmation: string | null;
}

/**
 * What a version row says about this device's stores, from everything the
 * page holds: the cached status, a retained host refusal for this version,
 * and the task store.
 *
 * The CHAT restriction is decided first and keeps its place. `pending` and
 * `floor-unsupported` cannot be displaced by retained RPC evidence: the first
 * is transient, and the second says this peer cannot honour consent at all,
 * so a refusal it once sent cannot turn the row back into an offer. Past
 * those, a fresh typed refusal outranks the cached answer that offered the
 * action.
 *
 * The TASK STORE comes second, and only ever adds. One "Install anyway"
 * consents to both losses, so a row the chat stores already restrict keeps
 * that restriction and gains the task sentence in its confirmation; a row the
 * chat stores leave alone is restricted by the task store on its own. A row
 * with no confirmation to add to - a pending survey, a withheld downgrade -
 * is returned as it is.
 */
export function hostVersionRowRestriction(input: {
  readonly offer: HostStoreFormatOffer;
  /** The host's typed chat-store refusal retained for THIS version, or `null`. */
  readonly chatRefusal: HostUpdateStoreFloorRefusal | null;
  /**
   * Whether the host answered a dispatch of THIS version with
   * `TASK_STORE_FORMAT_FLOOR_REASON`. That refusal carries no version and no
   * formats of its own, so the caller keys it by the version it dispatched.
   */
  readonly taskStoreRefused: boolean;
}): HostStoreFormatRestriction | null {
  const { offer } = input;
  const cached = hostStoreFormatRestriction(offer);
  if (cached?.kind === "pending" || cached?.kind === "floor-unsupported") {
    return cached;
  }
  const chat =
    input.chatRefusal === null
      ? cached
      : hostStoreFormatRestrictionFromRpc(input.chatRefusal);
  const task =
    hostTaskStoreFloorFacts(offer.version, offer.runningVersion) ??
    (input.taskStoreRefused
      ? refusedTaskStoreFloorFacts(offer.version, offer.runningVersion)
      : null);
  if (task === null) return chat;
  if (chat === null) return taskStoreRestriction(offer.version, task);
  if (chat.confirmation === null) return chat;
  return {
    ...chat,
    confirmation: `${chat.confirmation} ${taskStoreAlsoSentence(offer.version, task)}`,
  };
}

/**
 * The formats behind a task-store restriction. Either side is `null` when
 * this app cannot name it, which happens only for a refusal the HOST made:
 * its table can be newer than this app's, and a host on a staging or
 * development build has a version no table places.
 */
export interface TaskStoreFloorFacts {
  readonly targetReads: number | null;
  readonly onDisk: number | null;
}

/**
 * Whether `version` cannot open the task store the RUNNING host has stamped,
 * through the predicate the CLI and the host use (`taskStoreFloorBlock`).
 *
 * The running host's version is this page's evidence for what is on disk:
 * every start stamps the format that build writes, on a device with no local
 * tasks as well. Deliberately not the install record's version. Under
 * activation debt the record names bytes that have not started and so have
 * stamped nothing, and a pre-label from it would warn about a format the disk
 * does not have yet.
 *
 * `null` - the row is not pre-labelled - when that version is unknown or is
 * one the table does not judge (a staging or development host). The host's
 * own refusal still arrives for such a row, and maps to the same restriction
 * through `taskStoreRefused` above.
 */
export function hostTaskStoreFloorFacts(
  version: string,
  runningVersion: string | null,
): TaskStoreFloorFacts | null {
  if (runningVersion === null) return null;
  const onDisk = taskStoreFormatReadBy(runningVersion);
  if (onDisk === null) return null;
  const block = taskStoreFloorBlock(version, onDisk);
  if (block === null) return null;
  return { targetReads: block.targetReads, onDisk: block.onDisk };
}

/**
 * The facts for a row the HOST refused and this page could not pre-label:
 * whatever each version lets this app's table name, and `null` for the rest.
 */
function refusedTaskStoreFloorFacts(
  version: string,
  runningVersion: string | null,
): TaskStoreFloorFacts {
  return {
    targetReads: taskStoreFormatReadBy(version),
    onDisk:
      runningVersion === null ? null : taskStoreFormatReadBy(runningVersion),
  };
}

/**
 * A row the task store restricts on its own.
 *
 * `blocked`, like a chat store written in a newer format, so the row carries
 * the same "newer data" marker and the same Install anyway. What it costs is
 * milder and the copy says so: the host keeps running, local tasks stay
 * unopened and none can be created, and nothing is deleted.
 */
function taskStoreRestriction(
  version: string,
  task: TaskStoreFloorFacts,
): HostStoreFormatRestriction {
  const remedy = taskStoreRestoringBuild(task.onDisk);
  return {
    kind: "blocked",
    reason:
      task.targetReads === null || task.onDisk === null
        ? "Reads an older task store format than this device has"
        : `Reads task store format ${task.targetReads}; this device has ${task.onDisk}`,
    detail: `Can't open this device's task store; installing anyway leaves local tasks unopened until ${remedy} is installed.`,
    confirmation: `${taskStoreFormatsSentence(version, task)}, so local tasks won't open and new ones can't be created until ${remedy} is installed again. Nothing is deleted.`,
  };
}

/** The task sentence a chat restriction's confirmation gains. */
function taskStoreAlsoSentence(
  version: string,
  task: TaskStoreFloorFacts,
): string {
  const remedy = taskStoreRestoringBuild(task.onDisk);
  const formats =
    task.targetReads === null || task.onDisk === null
      ? `v${version} also reads an older task store format than this device has`
      : `v${version} also reads task store format ${task.targetReads} where this device has ${task.onDisk}`;
  return `${formats}, so local tasks won't open and new ones can't be created until ${remedy} is installed again; nothing in the task store is deleted.`;
}

function taskStoreFormatsSentence(
  version: string,
  task: TaskStoreFloorFacts,
): string {
  if (task.targetReads === null || task.onDisk === null) {
    return `This device's task store is in a newer format than v${version} reads`;
  }
  return `This device's task store is in format ${task.onDisk}. v${version} reads format ${task.targetReads}`;
}

function taskStoreRestoringBuild(onDisk: number | null): string {
  return onDisk === null
    ? "a host that can read it"
    : `a host that reads format ${onDisk}`;
}

/**
 * The failure line for the host's task-store refusal of a dispatched
 * version, in the shape `describeHostStoreFloorRpcRefusal` gives a chat one.
 */
export function describeHostTaskStoreFloorRefusal(
  version: string,
  runningVersion: string | null,
): string {
  const task = refusedTaskStoreFloorFacts(version, runningVersion);
  const remedy = taskStoreRestoringBuild(task.onDisk);
  const formats =
    task.targetReads === null || task.onDisk === null
      ? "it reads an older task store format than this device has"
      : `it reads task store format ${task.targetReads} and this device has ${task.onDisk}`;
  return `Can't install ${version}: ${formats}, so local tasks won't open and new ones can't be created until ${remedy} is installed again. Nothing is deleted. Install a version that can open it instead, or choose Install anyway for v${version} to proceed.`;
}

/**
 * The CHAT-store half of a row's restriction, from the cached status alone.
 * {@link hostVersionRowRestriction} is what a row is rendered from; this is
 * the part of it that reads `host.status`.
 */
export function hostStoreFormatRestriction(
  input: HostStoreFormatOffer,
): HostStoreFormatRestriction | null {
  // Read BEFORE the `storeFormats === null` return below, because whether the
  // floor APPLIES does not depend on what the host reported about its stores.
  const { applies, versionDowngrade } = storeFloorReach(input);
  // A peer that cannot be told about store-format loss must not be offered a
  // downgrade at all - not even behind Install anyway, because there is no
  // way for it to honour the consent that button collects. It predates the
  // floor: it will not survey, and `acceptStoreFormatLoss` is projected away
  // before it arrives. Withholding is the only honest answer, and it is
  // deliberately independent of `storeFormats`: a host that cannot honour
  // consent stays withheld whether or not it happens to report its formats.
  //
  // Gated on the VERSION relation, not on `applies`, and the difference is
  // the whole of this row's copy. Provenance widens what the floor EVALUATES
  // (a local-file install evaluates its upgrades too); it must not widen what
  // this branch WITHHOLDS, whose sentence is about being unable to downgrade.
  // The combination is nearly unreachable anyway - a host that reports its
  // install record speaks `host.status@1.5`, hence `host.update.install@1.3` -
  // but it is reachable transiently while the negotiated version reads null,
  // and there it would disable every row, upgrades included, under
  // downgrade-only copy.
  if (versionDowngrade && !input.installSupportsStoreFloor) {
    return unsupportedFloorRestriction(input.version);
  }
  // Nothing reported, and the peer CAN honour the floor: leave the row alone
  // and let the host's own pre-dispatch survey refuse it authoritatively.
  if (input.storeFormats === null) return null;
  // A move the floor does not evaluate is UNRESTRICTED, decided ONCE here so
  // every clause below reads as the survey question it actually is.
  // The CLI exits on `target-not-older` before it reads anything, so it never
  // sees the disk; every clause under this point consults survey data and can
  // therefore reach `newerStoresRestriction` for a move the CLI exempts
  // outright. That is how a plain upgrade over a source build still serving
  // newer stores lost its ordinary Update offer and demanded loss consent for
  // a move that loses nothing.
  if (!applies) return null;
  const target = resolveHostStoreFormats(input.version, input.publishedFormats);
  const chatDb = input.storeFormats.chatDb;
  // Formats FIRST, before either uncertain survey state. A target that reads
  // at least the installed side's format cannot make any store newly
  // unreadable, so nothing a survey could find - pending, failed or complete
  // - changes the answer. An rc.4 → rc.1 move inside one chat-store format is
  // the everyday case: both stamp 9, and holding it on "Checking chat stores…"
  // would wait for a walk whose result cannot matter.
  //
  // `storeFloorClearedByFormats` rather than a local `>=` because this is the
  // same predicate the CLI clears a move with before it walks the disk and
  // the host clears a refusal with before it sends one. Three ends, one rule;
  // a fourth spelling here is how they drift. The installed operand is the one
  // the CLI will hold, not always this build's own stamp - see
  // `installedSideKnowledge`.
  if (
    storeFloorClearedByFormats(
      target,
      installedSideKnowledge(input.install, chatDb.current),
    )
  ) {
    return null;
  }
  // Boot uncertainty is transient. Do not offer loss consent until the
  // first survey has answered, even if this target's metadata is unknown.
  if (chatDb.survey === "pending") {
    return {
      kind: "pending",
      reason: "Checking agent data stores…",
      detail: null,
      confirmation: null,
    };
  }
  // A completed empty survey has no chats to lose access to, even when the
  // target's format is unknown. A fresh RPC refusal can still override this
  // cached observation if a store appeared after the status poll.
  if (surveyCompleteAndEmpty(chatDb)) return null;
  if (target.kind === "unknown") return unknownTargetRestriction(input.version);
  // A failed survey read no file, so on its own it can only ever produce
  // uncertainty; the formats-first clearance above has already excused every
  // target that reads the installed side's files anyway, so what reaches here
  // is a target the formats could not clear over stores nobody could inspect.
  if (chatDb.survey === "failed") {
    return unreadableStoresRestriction(input.version);
  }
  if (chatDb.onDiskMax === null || chatDb.onDiskMax <= target.formats.chatDb) {
    return null;
  }
  // `null`, not an empty group: this path reads the cached `host.status`,
  // which reports whether the survey failed but never which epics - so it has
  // nothing to say about unreadable stores either way.
  return newerStoresRestriction(
    input.version,
    target.formats.chatDb,
    chatDb.onDiskMax,
    null,
  );
}

/**
 * How far the floor reaches for this row, decided the way the CLI's commit
 * tail decides it (`StoreFloorTargetIdentity`).
 *
 * `versionDowngrade` is the relation between two VERSIONS, which is what the
 * catalog row's copy is about. Between two registry artifacts it is also the
 * whole answer, because there the version IS the identity and the string
 * shortcuts apply. `null` for the declaration there, deliberately: a
 * declaration makes `storeFloorApplicability` evaluate unconditionally
 * because it is an ARCHIVE's own `version.json`, the word of a tree that named
 * itself. A catalog row is a signed registry artifact, and the manifest's
 * published formats describe it rather than override it; they still resolve
 * the target's format in the caller, where they belong.
 *
 * `applies` is the wider question: does the floor evaluate at all. With a
 * local archive on the INSTALLED end the recorded version is not the tree's
 * identity (`host ensure --from` records a bundled archive under the CLI's
 * OWN version), so the CLI withholds it from applicability and every move
 * evaluates - a forward move included. It is then cleared from formats when
 * the installed side can be placed, and walked when it cannot; the caller
 * mirrors both.
 */
function storeFloorReach(input: HostStoreFormatOffer): {
  readonly applies: boolean;
  readonly versionDowngrade: boolean;
} {
  const versionDowngrade = storeFloorApplicability(
    input.version,
    installedVersionOperand(input),
    null,
  ).applies;
  const localArchiveInstall =
    input.install !== null && input.install.source === "local-file";
  return { applies: versionDowngrade || localArchiveInstall, versionDowngrade };
}

/**
 * The version the floor compares the target against: the INSTALL RECORD's,
 * which is the operand the CLI passes for a registry artifact
 * (`readInstalledFloorOperands`, then `applicabilityOperands`). The CLI reads
 * the record's runtime version where it has one; `host.status` does not report
 * that, so a `--from` install's label stands in for it here.
 *
 * Not the running process's, and activation debt is where the two part: the
 * bytes on disk are ahead of the host still serving, so with 1.4.0 installed
 * over a running 1.2.0 a 1.3.0 row is an UPGRADE from the process and a
 * DOWNGRADE from the record. The CLI lands over the record, so the record
 * decides - otherwise this pre-check calls that row unrestricted and the CLI
 * surveys it, which is the disagreement the install report exists to end. The
 * panel already takes the same baseline for its catalog comparisons
 * (`comparisonBaseline`).
 *
 * `runningVersion` remains the fallback for a peer too old to report an
 * install, which is what every row was judged by before the field existed.
 */
function installedVersionOperand(input: HostStoreFormatOffer): string | null {
  return input.install === null ? input.runningVersion : input.install.version;
}

/**
 * The installed side as the CLI will place it: the RECORD's version and the
 * declaration the installed tree carries, through the same resolver the CLI
 * uses (`readInstalledFloorOperands` → `resolveHostStoreFormats`). A local
 * install with no declaration is the exception: the CLI resolves its runtime
 * version, which `host.status` does not report.
 *
 * Deliberately the record rather than this build's own `chatDb.current`, for
 * both provenances. The two disagree in exactly the states where the record is
 * right and `current` is not: under activation debt the install is ahead of
 * the running process, and an unreadable sidecar above the table's ceiling is
 * an installed side nobody can place - which the CLI answers by surveying, so
 * clearing here on a number the CLI never reads would be the permissive
 * disagreement this field exists to end. Only a peer too old to report an
 * install (`null`) falls back to `current`, which is what every row was
 * judged by before the field existed.
 */
function installedSideKnowledge(
  install: HostStatusInstall | null,
  current: number,
): HostStoreFormatsKnowledge {
  if (install === null) return { kind: "known", formats: { chatDb: current } };
  return resolveHostStoreFormats(install.version, install.declaredFormats);
}

/** A completed survey that found no chat store at all. */
function surveyCompleteAndEmpty(
  chatDb: HostStatusStoreFormats["chatDb"],
): boolean {
  return (
    chatDb.survey === "complete" &&
    chatDb.onDiskMax === null &&
    chatDb.epicCount === 0
  );
}

/**
 * A fresh host refusal outranks the catalog/status that offered the action.
 * Keep it actionable even when those retained reads cannot reproduce it.
 *
 * Deliberately WITHOUT the formats shortcut the cached path above applies.
 * `hostInstallStoreFloorRefusal` already runs `storeFloorClearedByFormats`
 * against the running build's own `CHAT_DB_SCHEMA_VERSION` and returns null
 * when it clears, so a refusal that reached this function is one the host
 * decided formats alone could NOT clear - with the authoritative version of
 * the same evidence. Re-deciding it here from a cached status would be a
 * second opinion formed from strictly less.
 */
export function hostStoreFormatRestrictionFromRpc(
  refusal: HostUpdateStoreFloorRefusal,
): HostStoreFormatRestriction {
  if (refusal.kind === "blocked" && refusal.targetChatDb !== null) {
    return newerStoresRestriction(
      refusal.targetVersion,
      refusal.targetChatDb,
      refusal.onDiskMax,
      {
        count: refusal.unreadableEpicCount,
        epicIds: refusal.unreadableEpicIds,
      },
    );
  }
  return refusal.reason === "target-format-unknown"
    ? unknownTargetRestriction(refusal.targetVersion)
    : unreadableStoresRestriction(refusal.targetVersion);
}

/**
 * The row is WITHHELD: this host is too old to be downgraded safely, and no
 * consent this page could collect would change that.
 *
 * `confirmation: null` is the whole mechanism - `VersionRow` reads a null
 * confirmation as "no Install anyway", so a non-null `reason` with no
 * confirmation disables the row and prints why. That is the same shape
 * `pending` already uses; this one is permanent until the host moves.
 *
 * Named `floor-unsupported` rather than `unsupported` because this folder
 * already has an `unsupported`: `OverviewDegradeReason`'s, which retires the
 * whole update region when a METHOD is absent. Different union, different
 * scope, and one word for both would have to be disambiguated by whoever read
 * it next.
 */
function unsupportedFloorRestriction(
  version: string,
): HostStoreFormatRestriction {
  return {
    kind: "floor-unsupported",
    reason: "Update this host before installing an older version",
    detail: `This host is too old to check whether v${version} can open this device's agents, so it can't be downgraded from here. Update the host first; older versions become available once it can check.`,
    confirmation: null,
  };
}

function unknownTargetRestriction(version: string): HostStoreFormatRestriction {
  return {
    kind: "unknown",
    reason: "Agent data store format not published",
    detail: `v${version} doesn't publish which agent data store format it reads, so this device's data can't be verified against it.`,
    confirmation: `v${version} doesn't publish which agent data store format it reads, so Traycer can't verify it can open this device's agents.`,
  };
}

function unreadableStoresRestriction(
  version: string,
): HostStoreFormatRestriction {
  return {
    kind: "failed",
    reason: "Agent data stores couldn't be read",
    // Already direction-neutral, and it has to stay that way: an install whose
    // own formats nobody can place sends upgrades down this branch too.
    detail:
      "This device's agent data stores couldn't be read, so installing this version may lose access to those agents.",
    confirmation: `This device's agent data stores couldn't be read, so Traycer can't verify v${version} can open them.`,
  };
}

/**
 * Stores the host's survey could not read, for a caller that HAS that
 * evidence.
 *
 * `null` is a distinct answer from `{count: 0}` and the reason this is an
 * explicit parameter: the authoritative RPC refusal can say "none of them
 * failed to read", while the cached `host.status` path has no per-epic list at
 * all and can only say nothing. Rendering an absent list as "0 epics could not
 * be read" would put a claim the status never made in the host's mouth.
 */
interface UnreadableStoreGroup {
  readonly count: number;
  readonly epicIds: readonly string[];
}

function newerStoresRestriction(
  version: string,
  targetFormat: number,
  onDiskMax: number | null,
  unreadable: UnreadableStoreGroup | null,
): HostStoreFormatRestriction {
  const formatDescription =
    onDiskMax === null ? "in a newer format" : `written in format ${onDiskMax}`;
  const targetDescription =
    targetFormat === NO_CHAT_STORE
      ? `v${version} doesn't read agent data stores`
      : `v${version} reads format ${targetFormat}`;
  // The consent this dialog collects is about losing access to chats, so the
  // stores whose fate is UNKNOWN belong in it as much as the proven ones -
  // they are the part of the loss the device cannot bound.
  const unreadableSentence =
    unreadable === null || unreadable.count === 0
      ? ""
      : ` ${describeEpicGroup(unreadable.count, unreadable.epicIds)} couldn't be read, so Traycer can't verify v${version} can open them.`;
  // The remedy names the FORMAT rather than a direction. This restriction is
  // no longer downgrade-only: over an install whose own formats nobody can
  // place, the floor evaluates an upgrade too, and "update forward" is
  // nonsense on the newest row - there may be nothing forward of it. What is
  // true in both directions is that access returns under a build that reads
  // what is on disk, and the picker this sentence appears in is where one is
  // chosen.
  const remedy = restoringBuild(onDiskMax);
  return {
    kind: "blocked",
    reason: newerStoresReason(targetFormat, onDiskMax),
    detail: `Can't open agent data stores written by a newer host; installing anyway loses access to those agents until ${remedy} is installed.`,
    confirmation: `This device has agent data stores ${formatDescription}. ${targetDescription}, so it can't open those agents, and it may fail to start until ${remedy} is installed.${unreadableSentence} Nothing is deleted; ${remedy} opens them again.`,
  };
}

/** "a host that reads format 10", or the vaguer form when the stamp is unknown. */
function restoringBuild(onDiskMax: number | null): string {
  return onDiskMax === null
    ? "a host that can read them"
    : `a host that reads format ${onDiskMax}`;
}

function newerStoresReason(
  targetFormat: number,
  onDiskMax: number | null,
): string {
  if (targetFormat === NO_CHAT_STORE) {
    return "Doesn't read this device's agent data stores";
  }
  if (onDiskMax === null) {
    return `Reads format ${targetFormat}; this device has newer agent data stores`;
  }
  return `Reads agent data store format ${targetFormat}; this device has ${onDiskMax}`;
}

/** The authoritative refusal may name epics a cached status had not seen. */
export function describeHostStoreFloorRpcRefusal(
  refusal: HostUpdateStoreFloorRefusal,
): string {
  const epics = describeEpicGroup(refusal.epicCount, refusal.epicIds);
  if (refusal.kind === "blocked") {
    const maximum =
      refusal.onDiskMax === null
        ? "maximum format could not be determined"
        : `format ${refusal.onDiskMax}`;
    // The unreadable group is reported only on this arm. An `indeterminate`
    // refusal's `epicIds` ARE the stores it could not establish, so naming
    // them a second time here would list the same epics twice under two
    // headings; `blocked` is the arm where they would otherwise vanish behind
    // the proven-newer ones.
    return `Can't install ${refusal.targetVersion}: ${epics} ${refusal.epicCount === 1 ? "uses" : "use"} a newer agent data store (${maximum}; ${targetFormatDescription(refusal.targetVersion, refusal.targetChatDb)}).${describeUnreadableClause(refusal)} ${overrideGuidance(refusal.targetVersion)}`;
  }
  const affected = refusal.epicCount > 0 ? ` for ${epics}` : "";
  const reason =
    refusal.reason === "target-format-unknown"
      ? "the target's agent data store format is unknown"
      : `the agent data stores could not be read${affected}`;
  return `Can't install ${refusal.targetVersion}: ${reason}. ${overrideGuidance(refusal.targetVersion)}`;
}

/**
 * The sentence naming stores the survey could not read at all, or `""` when
 * every store was readable.
 *
 * Separate from the proven-newer list because the two claims are not the same
 * strength and must not be merged into one count: `blocked` proves those epics
 * lose access, while these are epics whose fate nothing on this device can
 * speak for. Folding them together would report an unread stamp as proven.
 */
function describeUnreadableClause(
  refusal: HostUpdateStoreFloorRefusal,
): string {
  if (refusal.unreadableEpicCount === 0) return "";
  const group = describeEpicGroup(
    refusal.unreadableEpicCount,
    refusal.unreadableEpicIds,
  );
  return ` ${group} could not be read.`;
}

/**
 * "3 epics (a, b, …)" - a count, with as many ids as the refusal carried.
 *
 * The counts are unbounded while the id lists are capped at
 * `HOST_STORE_FLOOR_EPIC_ID_LIMIT`, so the ellipsis is the only thing telling
 * a reader the names are a sample rather than the whole set. One helper for
 * both groups, so the proven-newer and unreadable lists cannot drift into two
 * different truncation stories.
 */
function describeEpicGroup(count: number, epicIds: readonly string[]): string {
  const omitted = count > epicIds.length ? ", …" : "";
  const named =
    epicIds.length === 0 ? "" : ` (${epicIds.join(", ")}${omitted})`;
  return `${count} ${count === 1 ? "task" : "tasks"}${named}`;
}

function targetFormatDescription(
  version: string,
  format: number | null,
): string {
  if (format === null) return `${version}'s readable format is unknown`;
  return format === NO_CHAT_STORE
    ? `${version} does not read agent data stores`
    : `${version} reads ${format}`;
}

function overrideGuidance(version: string): string {
  // Direction-neutral for the same reason the restriction copy above is: the
  // refusal this renders can now arrive on an upgrade, where "update forward"
  // names nothing.
  return `Install a version that can open them instead, or choose Install anyway for v${version} to proceed and lose access to affected agents until one is installed.`;
}
