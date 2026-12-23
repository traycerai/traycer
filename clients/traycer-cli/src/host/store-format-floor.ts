/**
 * The store-format FLOOR GATE: the one refusal every CLI path that can land
 * OLDER host bytes runs before it stops or swaps anything, and before it
 * downloads anything wherever it can already place the target.
 *
 * ## Why a gate at all
 *
 * A host data directory is shared by every build that runs on it, and the
 * per-epic chat store (`<hostHome>/epic-state/<epicId>/chat/chat.db`) carries
 * a forward-only stamp. Host 1.2.0 speaks chat-store format 8; 1.3.0-rc.1 and
 * later write 9, and a build refuses a file stamped newer than it speaks. What
 * a user sees after installing 1.2.0 over a 1.3 data directory is not a
 * version choice, it is data loss with a crash loop on top: the refusal is
 * swallowed into "chat registry has not been hydrated", escapes as an
 * unhandled rejection, and 1.2.0's strict Sentry integration exits the
 * process. 1.2.0 is shipped and cannot be fixed, so the only honest place to
 * say no is HERE, in the actor about to place the bytes.
 *
 * ## The three answers, and why two of them refuse
 *
 * `decideStoreFormatFloor` (`@traycer/protocol/host/store-formats`) is
 * three-valued - `clear` / `blocked` / `indeterminate` - and this gate refuses
 * on both of the latter. An unreadable store is not evidence that it is
 * readable, and a target whose format nothing can name is not evidence that
 * its format is high enough. Everything about this module fails closed; the
 * ONE way past it is `--accept-store-format-loss`, which is explicit, named
 * after the loss it accepts, and never implied by anything else.
 *
 * In particular `--force` does NOT bypass it. `--force` means "replace a host
 * that has work in progress" - it skips the busy probe, which protects live
 * work that the user can decide to discard. The floor protects data the user
 * cannot get back by waiting, and conflating the two would put the escape
 * hatch behind the flag people already reach for when a host misbehaves -
 * which, for this failure, is precisely the symptom.
 *
 * ## What it costs
 *
 * Nothing on the paths that are not downgrades. `storeFloorApplicability` sends
 * every upgrade and same-version reinstall straight out, and
 * `storeFloorClearedByFormats` clears an rc→rc rollback from two table lookups
 * with no disk access at all. Only a move that actually crosses a store-format
 * boundary walks the epics: one read-only open and one row each, measured at
 * 7.9 ms over 22 epics / 144 MB, against a command that is about to transfer a
 * host bundle.
 *
 * ## The task store rides the same gate
 *
 * A data root holds a second forward-only store, the local task store
 * (`epic-homes/epic-homes.db`), and a host that cannot read its stamp leaves
 * every local task unopened until a newer host is installed again. No release
 * publishes what it reads there, so `taskStoreFloorBlock`
 * (`@traycer/protocol/host/store-formats`) answers from a table of releases,
 * and this gate applies it under three rules that keep it from ever refusing
 * an ordinary install:
 *
 * - It runs only past the applicability test, so an upgrade or a same-version
 *   reinstall never reaches it, and only a canonical stable or
 *   release-candidate target is judged - a staging or development build is
 *   not, whatever its version sorts as.
 * - The chat floor speaks first and keeps its verdict. One flag accepts both
 *   losses, so the task store refuses on its own only at the two returns
 *   where the chat floor CLEARED, and where the chat floor refuses it adds a
 *   sentence to that refusal. A task refusal that spoke first would read
 *   "nothing is deleted", be accepted, and carry the user past the chat
 *   refusal unread.
 * - A task store that cannot be read does not refuse. The cost of a wrong pass
 *   is tasks that do not open until the next update; the cost of a wrong
 *   refusal is a blocked install, repair installs included. That is looser
 *   than the chat floor on purpose, and it is logged at INFO.
 */
import {
  NEWEST_TASK_STORE_FORMAT,
  decideStoreFormatFloor,
  isReleasedHostVersion,
  resolveHostStoreFormats,
  storeFloorApplicability,
  storeFloorClearedByFormats,
  taskStoreFloorBlock,
  taskStoreFormatReadBy,
  type ChatDbStampFailure,
  type ChatDbStampFailureReason,
  type ChatDbStampReading,
  type HostStoreFormats,
  type HostStoreFormatsKnowledge,
  type StoreFormatFloorVerdict,
  type TaskStoreFloorBlock,
} from "@traycer/protocol/host/store-formats";
import type { ILogger, LogValue } from "../logger";
import { errorFromUnknown } from "../logger";
import type {
  HostInstallRecord,
  HostInstallSourceKind,
} from "../manifest/host-install";
import { parseHostVersionsManifestWithWarnings } from "../registry/manifest-schema";
import { resolveManifestUrl } from "../registry/manifest-url";
import { currentHostPlatformKey } from "../registry/platform-key";
import { fetchText } from "../registry/fetch-resource";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import {
  surveyChatDbStamps,
  surveyTaskStoreFormats,
  type TaskStoreFormatSurvey,
} from "./chat-store-survey";
import type { ChatStoreSurveyRoots } from "./chat-store-survey-roots";
import {
  describeQuiescenceGap,
  type SwapQuiescence,
  type SwapQuiescenceGap,
} from "./swap-quiescence";

/**
 * How many epics the refusal names before it collapses the rest into
 * "+N more".
 *
 * The message is read in a terminal and pasted into support threads, and the
 * decision it supports ("do I really want to lose these chats?") does not get
 * better after ten ids. The count is always exact, so nothing is hidden - only
 * the enumeration is bounded. `details` is capped at the same number so the
 * NDJSON envelope cannot grow without bound either.
 */
export const STORE_FORMAT_FLOOR_LISTED_EPICS = 10;

/**
 * How long the manifest read that resolves the TARGET's published formats may
 * take before the early gate gives up on it.
 *
 * Short, and safe to be short: giving up never refuses. A target nobody can
 * place yet is judged at the commit tail, from the registry entry the staged
 * bytes were resolved through and the archive's own declaration. The cost of a
 * timeout is a refusal that arrives after the transfer instead of before it.
 */
const STORE_FORMATS_LOOKUP_TIMEOUT_MS = 5_000;

/** Which command is about to land the bytes; prefixes the refusal. */
export type StoreFormatFloorSite =
  | "host install"
  | "host ensure"
  | "host update"
  | "host apply";

/**
 * Whether the two builds a move compares are both IDENTIFIED BY VERSION, which
 * decides whether the target's own declaration is what
 * `storeFloorApplicability` judges.
 *
 * `registry-artifact`: the target is a signed archive the registry names by
 * version, AND the installed build (if any) is too. Both strings are
 * identities, the version shortcuts hold, and the target's declaration only
 * resolves its format. `local-archive`: either end is a tree that named
 * itself - `host install --from`, a bundled desktop build, a stage promoted
 * from a local file, or a registry archive whose own stamp disagrees with its
 * catalog version - so a version string on one side or the other is not
 * identity. The installed side matters as much as the target: `host ensure
 * --from` records a local archive under the CLI's OWN version, so a registry
 * artifact of that version landing over it is a same-string move between
 * different bytes, and only the formats can say whether it is a downgrade.
 * With this, applicability sees no installed version and the target's
 * declaration (`applicabilityOperands`), so no string shortcut applies.
 *
 * KNOWN COST. A desktop provisions its host with `host ensure` from the
 * bundled archive, so its install record is `local-file` under the CLI's
 * version - and the first registry `host update` over it, like every
 * desktop bump that re-ensures a bundled build over an older host, is a
 * `local-archive` move that EVALUATES where the same strings between two
 * registry artifacts would stand aside. Evaluating is free whenever both
 * sides can be placed: the target's declaration or published formats and
 * the installed side's sidecar or table row clear a forward move from
 * formats alone, with no disk walk and no service probe. It costs the survey
 * (and, at the commit tail, the settle wait) only when the installed side
 * cannot be placed - a bundled build above the table's ceiling whose archive
 * predates the sidecar writer - and there one unreadable store refuses a
 * pure upgrade until `--accept-store-format-loss`, or the GUI's Install
 * anyway, says otherwise. That is deliberate: an installed side nobody can
 * place is exactly the one whose stores only a walk can vouch for, and the
 * GUI's registry-side estimate (`hostStoreFormatRestriction`) does not see
 * provenance, so its "unrestricted upgrade" is corrected by the CLI's typed
 * refusal rather than by a second pre-check. After that first registry
 * install the record is `registry` and the shortcuts return.
 */
export type StoreFloorTargetIdentity = "registry-artifact" | "local-archive";

/** What `install.json` says about the installed build. */
export interface InstalledProvenance {
  /** The record's `version`, which for `--from` is a label, not a release. */
  readonly recordVersion: string;
  readonly runtimeVersion: string | null;
  readonly sourceKind: HostInstallSourceKind;
  readonly archiveSha256: string | null;
}

/** The registry entry a target's bytes were resolved through. */
export interface TargetRegistryEntry {
  readonly storeFormats: HostStoreFormats | null;
}

/** Where the floor's operands came from, beyond the versions it compares. */
export interface StoreFloorProvenance {
  /** `null` when nothing is installed, or the record could not be read. */
  readonly installed: InstalledProvenance | null;
  /** `null` when no entry was read: a local archive, a promoted stage. */
  readonly targetEntry: TargetRegistryEntry | null;
  /** The target's archive digest equals the installed archive's. */
  readonly sameArchive: boolean;
}

export interface StoreFormatFloorInput {
  readonly environment: Environment;
  readonly targetIdentity: StoreFloorTargetIdentity;
  /**
   * Every host DATA root the target build could find stores in, from
   * `resolveChatStoreSurveyRoots`. More than one only on dev, where a pooled
   * identity home can hold what the run slot does not.
   *
   * An INPUT rather than something this module resolves, so a suite can state
   * a temp directory instead of inheriting the developer's own `~/.traycer` -
   * the same reason `installedStoreFormats` is passed in.
   */
  readonly surveyRoots: ChatStoreSurveyRoots;
  /** The version whose bytes are about to be placed. */
  readonly targetVersion: string;
  /**
   * The target's `storeFormats` as PUBLISHED on its registry manifest entry,
   * or `null` when the caller had no entry to read - a `--from` / bundled
   * archive, or a lookup that failed. `null` is not "no constraint": it sends
   * the resolution to the fixed table, which refuses anything above its
   * ceiling.
   */
  readonly publishedStoreFormats: HostStoreFormats | null;
  /**
   * What the ARCHIVE about to be installed declares about itself, from its
   * runtime `version.json`, or `null` when the caller cannot see one yet.
   *
   * `null` before staging is the honest answer, not a shortcut: a pre-stage
   * site has no archive to ask. It is what makes an off-ladder target stand
   * aside there and be judged at the commit tail instead, where the extracted
   * tree can finally answer for itself.
   */
  readonly declaredStoreFormats: HostStoreFormats | null;
  /**
   * The installed build's version (`installedFloorVersion`), or `null` when
   * nothing is installed. `null` still evaluates: a data directory
   * outlives the install that wrote it (the uninstaller deliberately keeps
   * user data), so "no host installed" is exactly the state in which a
   * downgrade is most likely to be attempted.
   */
  readonly installedVersion: string | null;
  /**
   * What the INSTALLED tree declares it writes, or `null`. See
   * `InstalledFloorOperands.storeFormats` - it is what keeps a build-stamped
   * install from walking the disk on a move that is not a downgrade.
   *
   * An input rather than something this module fetches, so a caller's test can
   * state the installed side instead of inheriting the developer's own
   * `~/.traycer`.
   */
  readonly installedStoreFormats: HostStoreFormats | null;
  readonly provenance: StoreFloorProvenance;
  /** `--accept-store-format-loss`. Never inferred from `--force`. */
  readonly acceptStoreFormatLoss: boolean;
  readonly site: StoreFormatFloorSite;
  readonly logger: ILogger;
}

/**
 * Refuse to land `targetVersion` when a store on disk is stamped above the
 * format it reads.
 *
 * Returns normally on `clear`, on a gate that does not apply, and on a
 * `blocked`/`indeterminate` verdict the caller explicitly accepted; throws
 * `E_HOST_STORE_FORMAT_FLOOR` otherwise. "Store" is the chat stores first and
 * the task store second: a chat verdict that clears still has the task store
 * to answer for (see the module docblock).
 */
export async function assertHostStoreFormatFloor(
  input: StoreFormatFloorInput,
): Promise<void> {
  if (input.provenance.sameArchive) {
    logFloorSameArchive(input);
    return;
  }
  const operands = applicabilityOperands(input);
  const applicability = storeFloorApplicability(
    input.targetVersion,
    operands.installedVersion,
    operands.declaredStoreFormats,
  );
  if (!applicability.applies) {
    logFloorNotApplicable({
      environment: input.environment,
      site: input.site,
      targetVersion: input.targetVersion,
      installedVersion: input.installedVersion,
      reason: applicability.reason,
      logger: input.logger,
    });
    return;
  }
  // Found before the chat floor decides anything and acted on only after it
  // has: the finding refuses on its own where the chat floor clears, and adds
  // a sentence where the chat floor refuses.
  const taskStore = await findTaskStoreFloorBlock(input);
  // The manifest's published field wins over the archive's own declaration:
  // the registry entry is stamped at RELEASE time from the same source
  // constant, and it is the value the host and the desktop resolve too, so
  // preferring it keeps the three actors reading one number. The declaration
  // is what answers for a build the registry never saw.
  const target = resolveHostStoreFormats(
    input.targetVersion,
    input.publishedStoreFormats ?? input.declaredStoreFormats,
  );
  // The INSTALLED side, from the installed tree's own declaration first and
  // the fixed table second - never from a manifest, which describes a build
  // that may not be the one on disk.
  //
  // The declaration is not a nicety here. A skipped walk always ALLOWS, but a
  // taken walk can return `indeterminate`, and that REFUSES - so an unknown
  // installed side does not merely cost milliseconds, it converts a clear
  // verdict into a refusal the moment any single store happens to be
  // unreadable (an EACCES, a `-wal` under an unwritable directory, an
  // exclusive lock - precisely the state a crash-looping host leaves behind).
  // Every build-stamped install is unplaceable by the table, so without the
  // declaration `host ensure` converging FORWARD onto its own bundled host
  // could be refused over a move that cannot lose anything, with no way past
  // it but a flag neither the desktop nor `make` passes.
  const installed =
    input.installedVersion === null
      ? null
      : resolveHostStoreFormats(
          input.installedVersion,
          input.installedStoreFormats,
        );
  if (storeFloorClearedByFormats(target, installed)) {
    input.logger.debug("Host store-format floor cleared without a disk walk", {
      environment: input.environment,
      site: input.site,
      targetVersion: input.targetVersion,
      installedVersion: input.installedVersion,
      targetChatDb: knownChatDb(target),
      installedChatDb: knownChatDb(installed),
    });
    settleTaskStoreFloor(input, taskStore);
    return;
  }
  const survey = await surveyChatDbStamps(input.surveyRoots);
  // An empty survey is `clear` inside `decideStoreFormatFloor` - a machine
  // with no chat stores has nothing an older target could fail to open, so an
  // unknown target format protects nothing there. This is why
  // `surveyChatDbStamps` must report a root it could not ENUMERATE as a
  // failure rather than as emptiness: the two are indistinguishable here.
  const verdict = decideStoreFormatFloor(target, survey);
  if (verdict.kind === "clear") {
    input.logger.info("Host store-format floor cleared", {
      environment: input.environment,
      site: input.site,
      targetVersion: input.targetVersion,
      installedVersion: input.installedVersion,
      targetChatDb: knownChatDb(target),
      epicsSurveyed: survey.readings.length,
    });
    settleTaskStoreFloor(input, taskStore);
    return;
  }
  const refusal = storeFormatFloorRefusal(
    input,
    target,
    installed,
    verdict,
    taskStore,
  );
  if (input.acceptStoreFormatLoss) {
    // The SAME facts the refusal would have carried, at WARN. A run that
    // accepted the loss should leave behind exactly what a run that refused it
    // would have shown, so a later "why are my chats gone" reads off one line.
    input.logger.warn(
      "Host store-format floor overridden by --accept-store-format-loss",
      {
        environment: input.environment,
        site: input.site,
        ...floorLogFields(input, target, verdict),
        ...taskStoreLogFields(taskStore),
        message: refusal.message,
      },
    );
    return;
  }
  input.logger.error(
    "Host store-format floor refused the target",
    {
      environment: input.environment,
      site: input.site,
      ...floorLogFields(input, target, verdict),
      ...taskStoreLogFields(taskStore),
    },
    null,
  );
  throw refusal;
}

/**
 * What the task store has to say about this target, or `null`.
 *
 * NEVER THROWS and never refuses: it only finds. `null` covers every way of
 * having nothing to say - a target the table does not judge, a target that
 * reads the newest format the table knows (no stamp can block it, so no file
 * is opened), a machine with no task store, and a task store that could not
 * be read. The last is the one worth a line: this floor stood aside over a
 * store that is there, and someone reading why tasks stopped opening after a
 * rollback should find that at INFO rather than infer it from silence.
 */
async function findTaskStoreFloorBlock(
  input: StoreFormatFloorInput,
): Promise<TaskStoreFloorBlock | null> {
  const targetReads = taskStoreFormatReadBy(input.targetVersion);
  if (targetReads === null || targetReads >= NEWEST_TASK_STORE_FORMAT) {
    return null;
  }
  const survey = await surveyTaskStoreFormats(input.surveyRoots).catch(
    (): TaskStoreFormatSurvey => ({ onDiskMax: null, unreadableRoots: 1 }),
  );
  if (survey.unreadableRoots > 0) {
    input.logger.info(
      "Host task store could not be read; the task-store floor stood aside",
      {
        environment: input.environment,
        site: input.site,
        targetVersion: input.targetVersion,
        installedVersion: input.installedVersion,
        targetTaskStore: targetReads,
        unreadableRoots: survey.unreadableRoots,
      },
    );
  }
  if (survey.onDiskMax === null) return null;
  return taskStoreFloorBlock(input.targetVersion, survey.onDiskMax);
}

/**
 * The task store's own word, at a return where the chat floor cleared.
 *
 * Refuses, or is overridden by the same flag at the same level, exactly as
 * the chat floor is: a run that accepted the loss leaves behind the line a
 * run that refused it would have shown.
 */
function settleTaskStoreFloor(
  input: StoreFormatFloorInput,
  taskStore: TaskStoreFloorBlock | null,
): void {
  if (taskStore === null) return;
  const refusal = taskStoreFloorRefusal(input, taskStore);
  const fields = {
    environment: input.environment,
    site: input.site,
    targetVersion: input.targetVersion,
    installedVersion: input.installedVersion,
    ...taskStoreLogFields(taskStore),
  };
  if (input.acceptStoreFormatLoss) {
    input.logger.warn(
      "Host task-store floor overridden by --accept-store-format-loss",
      { ...fields, message: refusal.message },
    );
    return;
  }
  input.logger.error("Host task-store floor refused the target", fields, null);
  throw refusal;
}

function taskStoreFloorRefusal(
  input: StoreFormatFloorInput,
  taskStore: TaskStoreFloorBlock,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    message: `${input.site}: refusing to install host ${input.targetVersion} over ${describeInstalled(input)} - it reads task store format ${taskStore.targetReads}, and this machine's task store is at format ${taskStore.onDisk}. ${describeTaskStoreLoss(taskStore)} Install a host that reads format ${taskStore.onDisk} instead, or rerun with --accept-store-format-loss to install it anyway and go without local tasks until one is installed.`,
    details: {
      environment: input.environment,
      site: input.site,
      verdict: "task-store-blocked",
      targetVersion: input.targetVersion,
      installedVersion: input.installedVersion,
      ...taskStoreLogFields(taskStore),
    },
    exitCode: 1,
  });
}

/**
 * What landing the target does to local tasks, as one sentence shared by the
 * task-only refusal and the chat refusal that carries it.
 */
function describeTaskStoreLoss(taskStore: TaskStoreFloorBlock): string {
  return `Local tasks would not open and new ones could not be created until a host that reads format ${taskStore.onDisk} is installed again; nothing in the task store is deleted.`;
}

/** The task finding for a log line or an error envelope; nothing when none. */
function taskStoreLogFields(taskStore: TaskStoreFloorBlock | null): {
  readonly [key: string]: LogValue;
} {
  if (taskStore === null) return {};
  return {
    targetTaskStore: taskStore.targetReads,
    onDiskTaskStore: taskStore.onDisk,
  };
}

/** The target's archive is the installed one, so no store can be lost. */
function logFloorSameArchive(input: {
  readonly environment: Environment;
  readonly site: StoreFormatFloorSite;
  readonly targetVersion: string;
  readonly installedVersion: string | null;
  readonly logger: ILogger;
}): void {
  input.logger.info(
    "Host store-format floor cleared: the target is the installed archive",
    {
      environment: input.environment,
      site: input.site,
      targetVersion: input.targetVersion,
      installedVersion: input.installedVersion,
    },
  );
}

/**
 * The record that the floor did not judge this move.
 *
 * Shared by the pre-stage gate and the commit tail so both sites say it, and
 * say it the same way. Two very different non-answers, logged at different
 * levels on purpose: `target-not-older` is the overwhelmingly common path
 * (every upgrade) and belongs at debug, while `target-off-ladder` means the
 * floor had nothing to judge the target BY - it stood aside rather than
 * cleared it - and an operator reading why a downgrade was allowed deserves to
 * find that at INFO rather than infer it from silence.
 */
function logFloorNotApplicable(args: {
  readonly environment: Environment;
  readonly site: StoreFormatFloorSite;
  readonly targetVersion: string;
  readonly installedVersion: string | null;
  readonly reason: "target-not-older" | "target-off-ladder";
  readonly logger: ILogger;
}): void {
  const fields = {
    environment: args.environment,
    site: args.site,
    targetVersion: args.targetVersion,
    installedVersion: args.installedVersion,
    reason: args.reason,
  };
  if (args.reason !== "target-off-ladder") {
    args.logger.debug("Host store-format floor not consulted", fields);
    return;
  }
  args.logger.info("Host store-format floor stood aside", {
    ...fields,
    detail:
      "the target is not a released host version and declares no store formats; the commit tail judges the staged archive's own declaration",
  });
}

function storeFormatFloorRefusal(
  input: StoreFormatFloorInput,
  target: HostStoreFormatsKnowledge,
  installed: HostStoreFormatsKnowledge | null,
  verdict: Exclude<StoreFormatFloorVerdict, { kind: "clear" }>,
  taskStore: TaskStoreFloorBlock | null,
): CliError {
  const head = `${input.site}: refusing to install host ${input.targetVersion} over ${describeInstalled(input)}`;
  // Direction-NEUTRAL, both sentences, and deliberately so: this gate is not
  // downgrade-only. Over an installed side nobody can place - a build-stamped
  // archive with no sidecar - `storeFloorApplicability` evaluates a forward
  // move too, so "update forward" can be advice to do what the operator is
  // already doing, and "survive the downgrade" can name a move that is not one.
  //
  // The flag accepts BOTH losses, so when the task store is blocked too the
  // refusal says so before it names the flag: the sentence about local tasks,
  // and a remedy that counts them in what is given up.
  const taskStoreSentence =
    taskStore === null
      ? ""
      : ` It also reads task store format ${taskStore.targetReads}, and this machine's task store is at format ${taskStore.onDisk}. ${describeTaskStoreLoss(taskStore)}`;
  //
  // Only a blocked verdict has proved a loss, so only it says the flag loses
  // those chats. An indeterminate one says what is actually known.
  const flag =
    verdict.kind === "blocked"
      ? ` and lose access to those agents${taskStore === null ? "" : " and to local tasks"}`
      : `, which may lose access to those agents${taskStore === null ? "" : " and will lose access to local tasks"}`;
  const remedy = `Install a host that can read them instead, or rerun with --accept-store-format-loss to install it anyway${flag}.`;
  const message =
    verdict.kind === "blocked"
      ? `${head} - it reads agent data store format ${verdict.targetChatDb}, and ${countedEpics(verdict.epics.length)} on this machine ${verdict.epics.length === 1 ? "carries" : "carry"} a newer one (${describeReadings(verdict.epics)}).${describeBlockedFailures(verdict.failures)} Those agents would be unreadable to it, and a host that meets a store it cannot open crash-loops rather than reporting it.${taskStoreSentence} ${remedy}`
      : `${head} - ${describeIndeterminate(input, verdict)}, so it cannot be shown that those agents survive the swap.${describeUnplacedInstalled(input, installed)}${taskStoreSentence} ${remedy}`;
  return cliError({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    message,
    details: {
      environment: input.environment,
      site: input.site,
      verdict: verdict.kind,
      // Carries `targetVersion` / `installedVersion` too - the same fields the
      // log line gets, from the same builder, so a support thread comparing an
      // NDJSON envelope against `cli.log` cannot find them disagreeing.
      ...floorLogFields(input, target, verdict),
      ...taskStoreLogFields(taskStore),
    },
    exitCode: 1,
  });
}

/**
 * The unreadable stores a BLOCKED verdict also found, or nothing.
 *
 * `blocked` wins over `indeterminate` because naming the proven-newer epics is
 * the more useful refusal - but the unreadable ones are still stores whose
 * fate this verdict cannot speak for, and a message that listed only the
 * proven ones would under-report what the user is about to lose. Leading space
 * included so the caller can concatenate an empty string away.
 */
function describeBlockedFailures(
  failures: readonly ChatDbStampFailure[],
): string {
  if (failures.length === 0) return "";
  return ` A further ${countedEpics(failures.length)} could not be read at all (${describeFailures(failures)}), so what a downgrade would do to ${failures.length === 1 ? "it" : "them"} cannot be shown either.`;
}

function describeIndeterminate(
  input: StoreFormatFloorInput,
  verdict: Extract<StoreFormatFloorVerdict, { kind: "indeterminate" }>,
): string {
  if (verdict.reason === "target-format-unknown") {
    // Reached past the point where the archive could answer: the early gate
    // defers a target it cannot place, so the entry clause is what was READ.
    const entry =
      input.provenance.targetEntry === null
        ? ""
        : "its registry entry publishes none, ";
    return `this CLI cannot tell which agent data store format ${input.targetVersion} reads (${entry}its archive declares no usable format, and it is newer than the versions this CLI has a built-in answer for)`;
  }
  return `${countedEpics(verdict.failures.length)} on this machine could not be read (${describeFailures(verdict.failures)})`;
}

function describeInstalled(input: {
  readonly installedVersion: string | null;
  readonly provenance: StoreFloorProvenance;
}): string {
  if (input.installedVersion === null) return "this machine's host data";
  return input.provenance.installed?.sourceKind === "local-file"
    ? `the installed ${input.installedVersion} (from a local archive)`
    : `the installed ${input.installedVersion}`;
}

/**
 * Why an unreadable store refused a move the installed side could have
 * cleared: nothing placed that side, so every store had to answer for itself.
 * Leading space included so the caller can concatenate an empty string away.
 */
function describeUnplacedInstalled(
  input: StoreFormatFloorInput,
  installed: HostStoreFormatsKnowledge | null,
): string {
  const record = input.provenance.installed;
  if (record === null || installed?.kind !== "unknown") return "";
  const runtime =
    record.runtimeVersion === null
      ? "no runtime version"
      : `runtime version ${record.runtimeVersion}`;
  const source =
    record.sourceKind === "registry" ? "the registry" : "a local archive";
  return ` The installed side gave no answer either: its record says ${record.recordVersion}, ${runtime}, from ${source}, and its files declare no usable store format.`;
}

function countedEpics(count: number): string {
  return count === 1 ? "1 task" : `${count} tasks`;
}

function describeReadings(readings: readonly ChatDbStampReading[]): string {
  return joinCapped(
    readings.map(
      (reading) => `${reading.epicId} at format ${reading.schemaVersion}`,
    ),
  );
}

function describeFailures(failures: readonly ChatDbStampFailure[]): string {
  return joinCapped(
    failures.map(
      (failure) =>
        `${failure.epicId}: ${describeFailureReason(failure.reason)}`,
    ),
  );
}

/**
 * A failure code as a sentence fragment.
 *
 * The message a user reads should say what happened, not name an enum; the
 * enum itself still travels in `details` for anything parsing the envelope.
 * `engine-unavailable` is the one that matters most to get right - it is a
 * statement about THIS PROCESS, and phrasing it as a damaged file would blame
 * the user's data for the CLI's runtime.
 */
function describeFailureReason(reason: ChatDbStampFailureReason): string {
  switch (reason) {
    case "linked-epic-directory":
      return "the task directory is a symbolic link";
    case "linked-chat-directory":
      return "the agent directory is a symbolic link";
    case "epic-state-not-a-directory":
      return "the task entry is not a directory";
    case "chat-directory-not-a-directory":
      return "the agent entry is not a directory";
    case "unreadable-epic-state-directory":
      return "the task state directory could not be read";
    case "chat-db-not-a-file":
      return "chat.db is not a regular file";
    case "missing-or-invalid-schema-version":
      return "it carries no usable format stamp";
    case "unreadable-chat-db":
      return "chat.db could not be read";
    case "engine-unavailable":
      return "this CLI has no SQLite engine under the runtime it is running on, so no store was examined";
    case "survey-failed":
      return "the survey did not complete";
  }
}

function joinCapped(parts: readonly string[]): string {
  const listed = parts.slice(0, STORE_FORMAT_FLOOR_LISTED_EPICS);
  const hidden = parts.length - listed.length;
  return hidden > 0
    ? `${listed.join("; ")}; +${hidden} more`
    : listed.join("; ");
}

/**
 * The verdict's facts, shaped for both the log line and the error `details`
 * so the two cannot drift. Capped at the same list length as the message: an
 * NDJSON error envelope is read by Desktop and by CI, and neither is served by
 * an unbounded epic array.
 */
function floorLogFields(
  input: StoreFormatFloorInput,
  target: HostStoreFormatsKnowledge,
  verdict: Exclude<StoreFormatFloorVerdict, { kind: "clear" }>,
): { readonly [key: string]: LogValue } {
  const blockedEpics =
    verdict.kind === "blocked" ? verdict.epics : ([] as const);
  // Both verdicts carry failures now. A blocked verdict used to drop them,
  // which meant the NDJSON envelope and the log line named only the epics the
  // survey could prove - and everything downstream that renders a refusal
  // (the consent warning, the typed GUI refusal) inherited that blind spot.
  const failures = verdict.failures;
  return {
    targetVersion: input.targetVersion,
    installedVersion: input.installedVersion,
    installedRecordVersion: input.provenance.installed?.recordVersion ?? null,
    installedRuntimeVersion: input.provenance.installed?.runtimeVersion ?? null,
    installedSource: input.provenance.installed?.sourceKind ?? null,
    targetChatDb: knownChatDb(target),
    targetFormatUnknownReason: target.kind === "unknown" ? target.reason : null,
    targetEntryRead: input.provenance.targetEntry !== null,
    blockedEpicCount: blockedEpics.length,
    blockedEpics: blockedEpics
      .slice(0, STORE_FORMAT_FLOOR_LISTED_EPICS)
      .map((reading) => ({
        epicId: reading.epicId,
        schemaVersion: reading.schemaVersion,
      })),
    unreadableEpicCount: failures.length,
    unreadableEpics: failures
      .slice(0, STORE_FORMAT_FLOOR_LISTED_EPICS)
      .map((failure) => ({ epicId: failure.epicId, reason: failure.reason })),
  };
}

function knownChatDb(
  knowledge: HostStoreFormatsKnowledge | null,
): number | null {
  if (knowledge === null || knowledge.kind !== "known") return null;
  return knowledge.formats.chatDb;
}

/**
 * What a caller's own early gate learned, carried down to the commit tail so
 * the LAST fail-closed check before the swap can re-run the same decision
 * without re-fetching anything.
 *
 * The early gate is where a refusal is cheap - nothing downloaded, nothing
 * stopped. This exists because `commitInstallFromSource` is the ONE funnel
 * every path shares, and a compatibility check whose coverage depends on every
 * caller having remembered to call it is not a floor. Threading the evidence
 * rather than re-deriving it keeps the late check from re-fetching, and from
 * falsely refusing a legitimate downgrade of a tree no staged entry describes.
 */
export interface StoreFormatFloorEvidence {
  /**
   * The version the caller's early gate actually cleared, or `null` when it
   * ran none (a caller with no version to resolve before staging).
   *
   * Checked against the version being committed rather than trusted. The stage
   * is a shared slot and the transfer is unlocked, so the bytes at the swap are
   * not always the bytes that were gated; when they differ, the published
   * formats below describe a different build and are dropped, which sends the
   * late check to the fixed table - and, above its ceiling, to a refusal.
   */
  readonly clearedVersion: string | null;
  /** See `StoreFormatFloorInput.publishedStoreFormats`. */
  readonly publishedStoreFormats: HostStoreFormats | null;
  /** See `StoreFormatFloorInput.acceptStoreFormatLoss`. */
  readonly acceptStoreFormatLoss: boolean;
  readonly site: StoreFormatFloorSite;
}

/**
 * The version the floor judges a tree by when no registry entry names it: the
 * ARCHIVE's own `version.json` stamp when it declares one, else the version the
 * install record carries.
 *
 * The two are different strings for one shape of install, and only one of them
 * describes the bytes. `host install --from ./host-v1.2.0.tar.gz` records
 * `local-host-v1.2.0.tar.gz-<timestamp>` - deliberately, so one local install
 * is distinguishable from the next - and that stamp is not a released version.
 * Judged by it, a genuinely released 1.2.0 archive reads as off-ladder and the
 * floor STANDS ASIDE on precisely the downgrade it exists to refuse. Judged by
 * the sidecar's `1.2.0`, the fixed table answers chat store format 8 and a
 * machine holding 9s blocks it.
 *
 * Preferred whether or not the declaration is itself a released version: a
 * stamp read off the tree is a better description of the tree than one derived
 * from a filename or a caller's prediction either way. An off-ladder stamp that
 * names no formats stands aside, which is why a registry build's never reaches
 * here (`floorTargetStamp`).
 */
export function storeFormatFloorBuildVersion(
  declaredRuntimeVersion: string | null,
  recordVersion: string,
): string {
  return declaredRuntimeVersion ?? recordVersion;
}

/**
 * The stamp the floor may judge a target by, or `null`.
 *
 * A registry build's off-ladder stamp is not one: its catalog version is the
 * release the registry names, so judging by the stamp would stand aside on a
 * build the catalog can place. A local tree has no such version to fall back
 * on, so its stamp stands.
 */
export function floorTargetStamp(
  target: Pick<HostInstallRecord, "runtimeVersion" | "source">,
): string | null {
  const { runtimeVersion } = target;
  return target.source.kind === "registry" &&
    runtimeVersion !== null &&
    !isReleasedHostVersion(runtimeVersion)
    ? null
    : runtimeVersion;
}

/**
 * The version the floor judges a commit by.
 *
 * With a registry entry, the catalog version: the bytes passed that entry's
 * digest, so it is the string the registry vouches for, and the ladder tests
 * need one. An archive stamp need not be SemVer, and a stamp that sorted above
 * the install, or off the ladder, would stand aside on a target whose entry
 * names an older format. Without an entry, what `floorTargetStamp` leaves.
 */
export function commitFloorTargetVersion(
  targetEntry: TargetRegistryEntry | null,
  declaredRuntimeVersion: string | null,
  committingVersion: string,
): string {
  return targetEntry === null
    ? storeFormatFloorBuildVersion(declaredRuntimeVersion, committingVersion)
    : committingVersion;
}

/**
 * The version the floor judges an install record by.
 *
 * A local install's `version` is a label, or the CLI's own version under
 * `host ensure`, so its runtime stamp names the build - when that stamp is a
 * release. A build stamp or the source-tree sentinel places on no ladder, and
 * the sentinel would even sort below every release. A registry install's
 * `version` is already the catalog's, and it is what the version shortcuts
 * compare.
 */
export function installedFloorVersion(
  record: Pick<HostInstallRecord, "version" | "runtimeVersion" | "source">,
): string {
  const { runtimeVersion } = record;
  return record.source.kind === "local-file" &&
    runtimeVersion !== null &&
    isReleasedHostVersion(runtimeVersion)
    ? runtimeVersion
    : record.version;
}

/**
 * The identity of a move, from both ends' records. See
 * `StoreFloorTargetIdentity`.
 *
 * A registry archive counts as named by its version only while its own stamp
 * agrees. Where they differ, the version shortcuts would decide on the catalog
 * string alone, and the archive's declaration would get no vote.
 */
export function storeFloorTargetIdentity(
  target: Pick<HostInstallRecord, "version" | "runtimeVersion" | "source">,
  installed: Pick<HostInstallRecord, "source"> | null,
): StoreFloorTargetIdentity {
  const targetNamedByVersion =
    target.source.kind === "registry" &&
    (target.runtimeVersion === null ||
      target.runtimeVersion === target.version);
  const installedNamedByVersion =
    installed === null || installed.source.kind === "registry";
  return targetNamedByVersion && installedNamedByVersion
    ? "registry-artifact"
    : "local-archive";
}

/** The floor's view of an install record. */
export function installedProvenanceOf(
  record: HostInstallRecord,
): InstalledProvenance {
  return {
    recordVersion: record.version,
    runtimeVersion: record.runtimeVersion,
    sourceKind: record.source.kind,
    archiveSha256: record.archiveSha256,
  };
}

/** Both archives are known and identical; a directory install has no digest. */
export function isSameArchive(
  targetSha256: string | null,
  installedSha256: string | null,
): boolean {
  return targetSha256 !== null && targetSha256 === installedSha256;
}

/**
 * The floor, re-checked at the commit tail from the version actually being
 * placed.
 *
 * Deliberately a full re-run rather than a "did the early gate pass?" flag.
 * Between the two the world moves: a host can open an epic and stamp a new
 * store while the archive downloads, and the staged bytes can be replaced by
 * another promoter. Both are answered by asking the question again here, where
 * the version is no longer a prediction.
 */
export async function assertStoreFormatFloorAtCommit(args: {
  readonly environment: Environment;
  readonly targetIdentity: StoreFloorTargetIdentity;
  /** See `StoreFormatFloorInput.surveyRoots`. */
  readonly surveyRoots: ChatStoreSurveyRoots;
  /**
   * The version the install RECORD will carry. Not necessarily the version
   * judged - see `declaredRuntimeVersion`.
   */
  readonly committingVersion: string;
  /**
   * The archive's own `version.json` stamp, or `null` when it declares none
   * or `floorTargetStamp` withholds it.
   *
   * Takes precedence over `committingVersion` as the version this check
   * judges unless a registry entry names the bytes
   * (`commitFloorTargetVersion`), because a record version can be derived from
   * a local filename while this one is read from the tree.
   */
  readonly declaredRuntimeVersion: string | null;
  /**
   * What the extracted tree about to be swapped in declares about itself.
   *
   * The tail is the FIRST point that can ask - a pre-stage gate has no archive
   * - and for an off-ladder build it is the only source of an answer at all.
   * Read from the bytes being committed rather than carried in the evidence,
   * so it describes what is actually landing.
   */
  readonly declaredStoreFormats: HostStoreFormats | null;
  readonly installedVersion: string | null;
  /** See `StoreFormatFloorInput.installedStoreFormats`. */
  readonly installedStoreFormats: HostStoreFormats | null;
  readonly provenance: StoreFloorProvenance;
  readonly evidence: StoreFormatFloorEvidence;
  readonly logger: ILogger;
}): Promise<void> {
  const targetVersion = commitFloorTargetVersion(
    args.provenance.targetEntry,
    args.declaredRuntimeVersion,
    args.committingVersion,
  );
  // Compared against the version JUDGED, not the one recorded: the published
  // formats were fetched for the manifest entry the early gate named, and if
  // the tree about to land calls itself something else then that entry
  // describes a different build. Dropping them sends the resolution to the
  // archive's own declaration and then to the fixed table - the fail-closed
  // direction - rather than clearing these bytes on another build's word. A
  // staged registry entry cannot differ here: it names these bytes, and the
  // judged version is its own.
  const sameBytesAsGated = args.evidence.clearedVersion === targetVersion;
  if (!sameBytesAsGated && args.evidence.clearedVersion !== null) {
    args.logger.warn(
      "Host store-format floor re-checked against different bytes than the early gate cleared",
      {
        environment: args.environment,
        site: args.evidence.site,
        clearedVersion: args.evidence.clearedVersion,
        committingVersion: args.committingVersion,
        declaredRuntimeVersion: args.declaredRuntimeVersion,
        targetVersion,
      },
    );
  }
  await assertHostStoreFormatFloor({
    environment: args.environment,
    targetIdentity: args.targetIdentity,
    surveyRoots: args.surveyRoots,
    targetVersion,
    publishedStoreFormats: stagedOrEvidencedStoreFormats(
      args.provenance.targetEntry,
      args.evidence,
      targetVersion,
    ),
    // NOT dropped when the bytes differ from what was gated: a declaration is
    // read off the tree being committed, so it describes those exact bytes
    // whatever the early gate looked at.
    declaredStoreFormats: args.declaredStoreFormats,
    installedVersion: args.installedVersion,
    installedStoreFormats: args.installedStoreFormats,
    provenance: args.provenance,
    acceptStoreFormatLoss: args.evidence.acceptStoreFormatLoss,
    site: args.evidence.site,
    logger: args.logger,
  });
}

/**
 * What `storeFloorApplicability` is allowed to see, by identity.
 *
 * Between two registry artifacts both versions are identities: applicability
 * sees the installed version and no declaration, so the version shortcuts
 * keep every ordinary registry upgrade and reinstall off the disk. With a
 * local archive on either end, no version string is identity: applicability
 * sees NO installed version (an unknown installed side always evaluates) and
 * the target's own declaration (which alone can place an off-ladder target).
 * Withholding the installed version rather than merely passing the
 * declaration matters for a target that declares nothing - a shipped 1.2.0
 * over an `ensure --from` install recorded as 1.2.0 would otherwise match
 * by string and skip. Neither operand is withheld from the format resolution
 * beside this; that always reads the real versions and sidecars.
 */
function applicabilityOperands(input: {
  readonly targetIdentity: StoreFloorTargetIdentity;
  readonly installedVersion: string | null;
  readonly declaredStoreFormats: HostStoreFormats | null;
}): {
  readonly installedVersion: string | null;
  readonly declaredStoreFormats: HostStoreFormats | null;
} {
  if (input.targetIdentity === "registry-artifact") {
    return {
      installedVersion: input.installedVersion,
      declaredStoreFormats: null,
    };
  }
  return {
    installedVersion: null,
    declaredStoreFormats: input.declaredStoreFormats,
  };
}

/**
 * The published formats that still describe the bytes being committed, or
 * `null`.
 *
 * Both post-stage checks resolve this the SAME way and must keep doing so: the
 * published field was fetched for the manifest entry the early gate named, so
 * it only speaks for a tree that still calls itself that version. Shared
 * rather than written twice because the two checks disagreeing about which
 * build is landing is precisely the bug class this file keeps producing.
 */
function publishedStoreFormatsForTarget(
  evidence: StoreFormatFloorEvidence,
  targetVersion: string,
): HostStoreFormats | null {
  if (evidence.clearedVersion !== targetVersion) return null;
  return evidence.publishedStoreFormats;
}

/**
 * What the post-stage checks resolve as published: the entry the staged bytes
 * were resolved through, which needs no version test because those bytes passed
 * that entry's digest, else what the early gate carried down.
 *
 * Staging reads the manifest under the registry client's own retry budget, so
 * this is what still answers when the gate's short lookup did not.
 */
export function stagedOrEvidencedStoreFormats(
  stagedEntry: TargetRegistryEntry | null,
  evidence: StoreFormatFloorEvidence,
  targetVersion: string,
): HostStoreFormats | null {
  return (
    stagedEntry?.storeFormats ??
    publishedStoreFormatsForTarget(evidence, targetVersion)
  );
}

/**
 * The floor's LAST word, run after the writer has been stopped and immediately
 * before the swap.
 *
 * The commit-tail check above still runs, and still runs first: it refuses
 * before anything is stopped, which is where a refusal belongs. This one
 * exists because that check is not authoritative. Between it and the rename
 * the installer hashes the executable, writes the record and stops the host -
 * and a host still up for any of that can open a chat and migrate a store
 * forward, so the survey that cleared the move describes a machine that no
 * longer exists.
 *
 * Three arms, and the third is the new one:
 *
 * | floor applies | quiescence | outcome |
 * | --- | --- | --- |
 * | no | - | return; every upgrade pays nothing here |
 * | yes | established | re-survey, and refuse on what it finds |
 * | yes | **not established** | **refuse** |
 *
 * The third arm is not pedantry. A survey taken while a writer is live cannot
 * be shown to still hold at the rename, and the paths that reach it are real:
 * the POSIX bytes-only lifecycle stops nothing at all, and the Desktop-managed
 * macOS route deliberately swallows a `hung` stop - the pid observed STILL
 * ALIVE after the full grace - and proceeds. Those are exactly the machines
 * where a downgrade would land under a running 1.3 host.
 *
 * It costs the ordinary update nothing: applicability answers from two version
 * strings and a same-format move from two format numbers, and the quiescence
 * probe is taken through `observeQuiescence` only past both - so an upgrade
 * returns before the probe or any disk walk, with the host already stopped and
 * every second here host downtime.
 */
export async function assertStoreFormatFloorAfterStop(args: {
  readonly environment: Environment;
  readonly targetIdentity: StoreFloorTargetIdentity;
  /** See `StoreFormatFloorInput.surveyRoots`. */
  readonly surveyRoots: ChatStoreSurveyRoots;
  /** Already resolved through {@link commitFloorTargetVersion}. */
  readonly targetVersion: string;
  readonly declaredStoreFormats: HostStoreFormats | null;
  readonly installedVersion: string | null;
  readonly installedStoreFormats: HostStoreFormats | null;
  /** See `stagedOrEvidencedStoreFormats` - the same value the tail check used. */
  readonly publishedStoreFormats: HostStoreFormats | null;
  readonly provenance: StoreFloorProvenance;
  /**
   * The quiescence probe, LAZY: asked only once applicability and formats
   * have failed to settle the move. It can wait out the service manager's
   * settle window (`SERVICE_SETTLE_TIMEOUT_MS` in `swap-quiescence.ts`) with
   * the host already stopped - host downtime - and an upgrade or a
   * same-format rollback must not pay it for an answer this function never
   * reads.
   */
  readonly observeQuiescence: () => Promise<SwapQuiescence>;
  readonly acceptStoreFormatLoss: boolean;
  readonly site: StoreFormatFloorSite;
  readonly logger: ILogger;
}): Promise<void> {
  if (args.provenance.sameArchive) {
    logFloorSameArchive(args);
    return;
  }
  const operands = applicabilityOperands(args);
  const applicability = storeFloorApplicability(
    args.targetVersion,
    operands.installedVersion,
    operands.declaredStoreFormats,
  );
  if (!applicability.applies) {
    logFloorNotApplicable({
      environment: args.environment,
      site: args.site,
      targetVersion: args.targetVersion,
      installedVersion: args.installedVersion,
      reason: applicability.reason,
      logger: args.logger,
    });
    return;
  }
  // FORMATS FIRST, and the ordering is the whole point. Quiescence only
  // matters when the formats cannot settle the move on their own: if the
  // target writes a stamp at least as new as the installed build's, nothing
  // any writer could do in the swap window makes a store unreadable to it.
  // Demanding quiescence ahead of this refused a routine `0.0.0-dev` ->
  // `0.0.0-dev` dev convergence - both declaring chatDb 9 - because a slotted
  // dev machine always spans more than one survey root, and the refusal then
  // claimed the target read an OLDER format with both sides at 9.
  const target = resolveHostStoreFormats(
    args.targetVersion,
    args.publishedStoreFormats ?? args.declaredStoreFormats,
  );
  const installed =
    args.installedVersion === null
      ? null
      : resolveHostStoreFormats(
          args.installedVersion,
          args.installedStoreFormats,
        );
  if (storeFloorClearedByFormats(target, installed)) {
    args.logger.debug(
      "Host store-format floor cleared after the stop without a disk walk",
      {
        environment: args.environment,
        site: args.site,
        targetVersion: args.targetVersion,
        installedVersion: args.installedVersion,
      },
    );
    return;
  }
  // Only now. Everything above answered from two version strings and two
  // format numbers; this is the first step that leaves the process.
  const quiescence = await args.observeQuiescence();
  if (!quiescence.established) {
    const refusal = quiescenceRefusal(
      args,
      quiescence.reason,
      // What the formats failed to settle is not always "older": a target
      // whose declaration is known over an installed build the table cannot
      // place (a release above its ceiling with no readable sidecar) is
      // INCOMPARABLE, and the refusal must not assert an ordering it never
      // established - a same-version repair reinstall reaches this arm.
      quiescenceFormatsVerdict(target, installed),
    );
    const fields = {
      environment: args.environment,
      site: args.site,
      targetVersion: args.targetVersion,
      installedVersion: args.installedVersion,
      quiescenceGap: quiescence.reason,
    };
    if (args.acceptStoreFormatLoss) {
      args.logger.warn(
        "Host store-format floor could not establish quiescence; overridden by --accept-store-format-loss",
        { ...fields, message: refusal.message },
      );
      return;
    }
    args.logger.error(
      "Host store-format floor refused a downgrade it could not survey authoritatively",
      fields,
      null,
    );
    throw refusal;
  }
  // Quiesced, so this survey describes the machine as the target will find it.
  // The published formats are the ones the tail check already resolved - never
  // re-fetched, because a manifest read with the host stopped would put a
  // network round trip inside the swap window.
  await assertHostStoreFormatFloor({
    environment: args.environment,
    targetIdentity: args.targetIdentity,
    surveyRoots: args.surveyRoots,
    targetVersion: args.targetVersion,
    publishedStoreFormats: args.publishedStoreFormats,
    declaredStoreFormats: args.declaredStoreFormats,
    installedVersion: args.installedVersion,
    installedStoreFormats: args.installedStoreFormats,
    provenance: args.provenance,
    acceptStoreFormatLoss: args.acceptStoreFormatLoss,
    site: args.site,
    logger: args.logger,
  });
}

function quiescenceFormatsVerdict(
  target: HostStoreFormatsKnowledge,
  installed: HostStoreFormatsKnowledge | null,
): string {
  if (target.kind !== "known") return "its agent data store format is unknown";
  if (installed === null) {
    return "no installed build vouches for this machine's agent data stores";
  }
  return installed.kind === "known"
    ? "it reads an older agent data store format"
    : "its agent data store format cannot be compared with the installed build's";
}

function quiescenceRefusal(
  args: {
    readonly environment: Environment;
    readonly targetVersion: string;
    readonly installedVersion: string | null;
    readonly provenance: StoreFloorProvenance;
    readonly site: StoreFormatFloorSite;
  },
  reason: SwapQuiescenceGap,
  formatsVerdict: string,
): CliError {
  // With the manager out of reach the formats verdict and the override are
  // beside the point: the person can do one thing, and the message says it.
  const message =
    reason === "service-manager-unreachable"
      ? `${args.site}: ${describeQuiescenceGap(reason)}. Nothing has been replaced. Run this from a desktop or login session.`
      : `${args.site}: refusing to install host ${args.targetVersion} over ${describeInstalled(args)} - ${formatsVerdict}, and ${describeQuiescenceGap(reason)}. Nothing has been replaced. Stop the host and retry, or rerun with --accept-store-format-loss to install it anyway and lose access to any agents it cannot open.`;
  return cliError({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    message,
    details: {
      environment: args.environment,
      site: args.site,
      verdict: "quiescence-unproven",
      quiescenceGap: reason,
      targetVersion: args.targetVersion,
      installedVersion: args.installedVersion,
    },
    exitCode: 1,
  });
}

/**
 * Evidence for a caller that could NOT gate early - it had no concrete version
 * before staging (`--from`, an implicit `latest`), or the early gate could not
 * place the version it had.
 *
 * `clearedVersion: null` is a statement, not a placeholder: the commit tail
 * reads it as "nothing was pre-cleared", resolves the target from the staged
 * entry, the archive's declaration and the fixed table, and refuses anything
 * none of them can place. That is the point - a path that cannot name its
 * target in advance must be MORE conservative at the swap, not exempt from the
 * check.
 */
export function ungatedStoreFormatFloorEvidence(
  site: StoreFormatFloorSite,
  acceptStoreFormatLoss: boolean,
): StoreFormatFloorEvidence {
  return {
    clearedVersion: null,
    publishedStoreFormats: null,
    acceptStoreFormatLoss,
    site,
  };
}

/**
 * The early gate for a command that has already resolved a CONCRETE target
 * version: consult the floor, and hand back the evidence for the commit tail.
 *
 * The manifest read is inside the gate rather than before it, so the ordinary
 * upgrade pays nothing: `storeFloorApplicability` answers from two version
 * strings, and only a move that is actually backwards goes to the network for
 * the target's published formats. That ordering is the whole reason this
 * helper exists instead of each caller resolving the formats itself - a lookup
 * hoisted above the applicability test would put a manifest fetch on every
 * `host install --release`, including the ones that install something newer.
 *
 * It refuses only what it can place. A target it cannot - the lookup timed out
 * or failed, the entry is missing or silent, or no entry applies - goes to the
 * commit tail, which every install passes through and which holds what this
 * gate does not: the entry the bytes were resolved through and the archive's
 * own declaration. The tail still refuses a target nothing can place.
 *
 * Callers with no concrete version yet (`--from`, an implicit `latest`) skip
 * this and rely on `assertStoreFormatFloorAtCommit`, which sees the version
 * that actually resolved.
 */
export async function gateStoreFormatFloor(args: {
  readonly environment: Environment;
  /** See `StoreFormatFloorInput.surveyRoots`. */
  readonly surveyRoots: ChatStoreSurveyRoots;
  readonly targetVersion: string;
  readonly installedVersion: string | null;
  /**
   * Whether the target is a REGISTRY version whose manifest entry may publish
   * its store formats. False for a local archive or this build's own bundled
   * host: those have no entry to read, so this gate has only the fixed table
   * and asking the network would be a round trip that cannot answer.
   */
  readonly consultRegistry: boolean;
  readonly publishedEntry?: LookedUpTargetEntry | null;
  /** See `StoreFormatFloorInput.installedStoreFormats`. */
  readonly installedStoreFormats: HostStoreFormats | null;
  readonly installedProvenance: InstalledProvenance | null;
  readonly acceptStoreFormatLoss: boolean;
  readonly site: StoreFormatFloorSite;
  readonly logger: ILogger;
}): Promise<StoreFormatFloorEvidence> {
  const evidence = {
    clearedVersion: args.targetVersion,
    acceptStoreFormatLoss: args.acceptStoreFormatLoss,
    site: args.site,
  };
  // A pre-stage site holds no archive, so the applicability test sees no
  // declaration - which is exactly how an off-ladder target reaches its
  // `target-off-ladder` answer here and is judged at the commit tail instead.
  const applicability = storeFloorApplicability(
    args.targetVersion,
    args.installedVersion,
    null,
  );
  if (!applicability.applies) {
    // Logged HERE and not only inside the gate below: this early return is the
    // one that runs on every ordinary install, so leaving it silent would mean
    // the "stood aside" record the module promises appears at a pre-stage site
    // exactly never.
    logFloorNotApplicable({
      environment: args.environment,
      site: args.site,
      targetVersion: args.targetVersion,
      installedVersion: args.installedVersion,
      reason: applicability.reason,
      logger: args.logger,
    });
    return { ...evidence, publishedStoreFormats: null };
  }
  const entry = args.consultRegistry
    ? await lookupTargetRegistryEntry(
        args.environment,
        args.targetVersion,
        args.logger,
      )
    : (args.publishedEntry ?? null);
  const publishedStoreFormats = entry?.storeFormats ?? null;
  const target = resolveHostStoreFormats(
    args.targetVersion,
    publishedStoreFormats,
  );
  if (target.kind === "unknown") {
    args.logger.info("Host store-format floor deferred to the commit tail", {
      environment: args.environment,
      site: args.site,
      targetVersion: args.targetVersion,
      installedVersion: args.installedVersion,
      targetEntryRead: entry !== null,
      targetFormatUnknownReason: target.reason,
    });
    return ungatedStoreFormatFloorEvidence(
      args.site,
      args.acceptStoreFormatLoss,
    );
  }
  await assertHostStoreFormatFloor({
    environment: args.environment,
    // A pre-stage gate holds no archive tree and no install record yet - it
    // names a version and nothing else, so the version shortcuts are all it
    // can judge by. That is the right answer for a registry version and the
    // provisional one for `host ensure`'s own-build minimum (a bundled
    // archive the gate sees only as the CLI's version): the commit tail
    // re-judges from the records' real provenance and the extracted tree.
    // Judging here as a local archive would put the survey walk on every
    // pre-stage gate for nothing the tail does not do better.
    targetIdentity: "registry-artifact",
    surveyRoots: args.surveyRoots,
    targetVersion: args.targetVersion,
    publishedStoreFormats,
    declaredStoreFormats: null,
    installedVersion: args.installedVersion,
    installedStoreFormats: args.installedStoreFormats,
    provenance: {
      installed: args.installedProvenance,
      targetEntry: entry,
      sameArchive: isSameArchive(
        entry?.archiveSha256 ?? null,
        args.installedProvenance?.archiveSha256 ?? null,
      ),
    },
    acceptStoreFormatLoss: args.acceptStoreFormatLoss,
    site: args.site,
    logger: args.logger,
  });
  return { ...evidence, publishedStoreFormats };
}

/** A target's entry, with the digest of this platform's archive. */
interface LookedUpTargetEntry extends TargetRegistryEntry {
  readonly archiveSha256: string | null;
}

/**
 * The TARGET's registry entry, looked up on the manifest, or `null` when the
 * manifest has none or could not be read in time.
 *
 * Modelled on `createRegistryYankLookup`, which also never fails the command
 * over an unreachable manifest. Every failure here yields `null`, which leaves
 * the target to the fixed table and then to the commit tail.
 *
 * Only ever called on a path that has already decided the target is not
 * provably newer than the install, so an offline machine pays this timeout on
 * a downgrade and never on an ordinary update.
 */
async function lookupTargetRegistryEntry(
  environment: Environment,
  version: string,
  logger: ILogger,
): Promise<LookedUpTargetEntry | null> {
  const manifestUrl = resolveManifestUrl().url;
  const controller = new AbortController();
  let watchdogExpired = false;
  const watchdog = setTimeout(() => {
    watchdogExpired = true;
    controller.abort();
  }, STORE_FORMATS_LOOKUP_TIMEOUT_MS);
  try {
    const body = await fetchText(manifestUrl, {
      signal: controller.signal,
      onHeartbeat: null,
    });
    const parsed: unknown = JSON.parse(body);
    const manifest = parseHostVersionsManifestWithWarnings(
      parsed,
      manifestUrl,
    ).manifest;
    const entry = manifest.versions.find((row) => row.version === version);
    if (entry === undefined) return null;
    return {
      storeFormats: entry.storeFormats,
      archiveSha256: entry.platforms[currentHostPlatformKey()]?.sha256 ?? null,
    };
  } catch (err) {
    logger.warn("Host store-format lookup failed", {
      environment,
      manifestUrl,
      version,
      watchdogExpired,
      errorName: errorFromUnknown(err).name,
    });
    return null;
  } finally {
    clearTimeout(watchdog);
  }
}
