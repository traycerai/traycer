import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import { taskHomeSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  selectTaskEnvironment,
  verifyTaskTarget,
  type TaskEnvironmentPreview,
  type TaskEnvironmentReceipt,
} from "./environment-task";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import { listHarnessModelsResponseSchema } from "@traycer/protocol/host/agent/shared";
import {
  createEpicResponseSchemaV18,
  isEpicCreateIntentChatCommitted,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  accountForTraycerProfileId,
  traycerProfileIdForAccount,
} from "@traycer/protocol/host/traycer-account-profile";
import {
  AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { CURRENT_EPIC_VERSION } from "@traycer-clients/shared/epic/epic-version";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { defaultProfileForSignedOutTerminal } from "../../../shared/providers/provider-ambient-auth";
import { providerIdFromHarnessOrProviderName } from "../../../shared/providers/provider-harness-ids";
import { isAdmittingAnswer } from "../../../shared/host-transport/host-door-state";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
} from "../../../shared/host-transport/host-messenger";
import { RetryEpisodeOutcomeUnknownError } from "../../../shared/host-transport/retrying-messenger";
import { DEFAULT_DIAL_TIMEOUT_MS } from "../../../shared/host-transport/transport-config";
import { config } from "../config";
import { denied, unsupported } from "../internal/environment-directory";
import { readEpicId, readAgentId } from "../internal/agent-context";
import { resolveHostAuth, type HostAuth } from "../internal/host-auth";
import {
  FRAME_TIMEOUT_MS,
  hostRpcToCliError,
  hostRpcWroteNoRequest,
  invalidHostResponseError,
  isManagedDoorRefusal,
  isRequestVersionProjectionError,
  parseUserInput,
  PLAIN_DISPATCH,
  resolveEndpoint,
  resolveManagedEndpoint,
  type HostRpcDispatch,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import {
  isManagedSignIn,
  readManagedActor,
} from "../internal/managed-host-auth";
import { CREDENTIALS_LOCK_WAIT_MS } from "../store/credentials-store";
import { cliTaskCreateKeysDir } from "../store/paths";
import {
  clearTaskCreateKey,
  readTaskCreateKey,
  taskCreateKeyRecordPath,
  withTaskCreateKeyLock,
  writeTaskCreateKey,
  TASK_CREATE_FINGERPRINT_VERSION,
  type TaskCreateKeyRecord,
  type TaskSandboxPlan,
  type TaskSandboxPurchase,
  TASK_CREATE_KEY_TTL_MS,
} from "../store/task-create-keys";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  toCliError,
} from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import {
  localTaskPlacement,
  managedLocalTaskPlacement,
  openTaskPlacement,
  readTaskCloud,
  readTaskHosts,
  requestPlacedModelCatalog,
  selectTaskHost,
  type TaskPlacement,
  type TaskCloud,
} from "../internal/task-placement";
import { payersNotKnownYet } from "../internal/traycer-accounts";
import {
  createTaskSandbox,
  planTaskSandbox,
  readyTaskSandbox,
  TaskSandboxNeedsFreshKeyError,
  TaskSandboxCreatedRefusal,
} from "../internal/task-sandbox";

/**
 * Starts a task as the signed-in person. Without an explicit destination it
 * uses this machine's host and the personal account. With a destination, the
 * selected host determines task ownership and first-message billing. On a
 * machine whose sign-in is managed (a sandbox), a Task on this machine is
 * started as the account its host acts for: the owner of a person's sandbox,
 * the environment of a team's.
 *
 * The host owns title generation and the first turn. Exit 0 means the host
 * accepted the task, first agent and initial message.
 */
export interface TaskCreateOptions {
  readonly environmentSelector?: string;
  readonly title: string | null;
  readonly message: string;
  readonly workspaces: readonly string[];
  readonly repos: readonly string[];
  readonly harness: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly permissionMode: string | null;
  readonly profile: string | null;
  readonly idempotencyKey: string | null;
  readonly host: string | null;
  readonly sandbox: boolean;
  readonly team: string | null;
}

/**
 * `epic.create@1.1` is the local-first create: seeded into this host's store
 * as the person, and the minor whose create refusal arrives as data. Below it
 * the request is refused before any frame, which reads as "update the host".
 */
const LOCAL_FIRST_CREATE_FLOOR = {
  method: "epic.create",
  version: { major: 1, minor: 1 },
} as const;

/** A host from this on reads from a Traycer chat which account pays for it. */
const TRAYCER_ACCOUNTS_FLOOR = {
  method: "providers.list",
  version: { major: 10, minor: 26 },
} as const;

/**
 * How long a second run of a key waits on its lock before it gives up having
 * created nothing. One create holds the lock for a single attempt, a dial and
 * its response wait, with no attestation window and no resend after a
 * refreshed sign-in; the wait allows twice that plus the credentials lock
 * wait. Read when the command runs, not at import.
 */
function keyLockWaitMs(): number {
  return (
    2 * (DEFAULT_DIAL_TIMEOUT_MS + FRAME_TIMEOUT_MS) + CREDENTIALS_LOCK_WAIT_MS
  );
}

interface TaskCreateInput {
  readonly title: string;
  readonly message: string;
  readonly workspaces: readonly string[];
  readonly repos: readonly { readonly owner: string; readonly repo: string }[];
  readonly settings: PendingSettings;
}

type EpicCreateRequest = RequestOfMethod<HostRpcRegistry, "epic.create">;
type RequestSettings = NonNullable<
  NonNullable<EpicCreateRequest["chat"]>["initialMessage"]
>["settings"];
type PendingSettings = Omit<RequestSettings, "model"> & {
  readonly model: string | null;
};

interface TaskIds {
  readonly taskId: string;
  readonly agentId: string;
}

/**
 * What a sent create came to. `not-created` is only ever a failure that
 * PROVES nothing was made; anything the host may have committed is
 * `unknown`, and a key record keeps its `intent` for it.
 */
type CreateOutcome =
  | { readonly kind: "created" }
  | { readonly kind: "created-opening-failed"; readonly error: CliError }
  | { readonly kind: "not-created"; readonly error: unknown }
  | { readonly kind: "unknown"; readonly error: unknown };

export function buildTaskCreateCommand(opts: TaskCreateOptions): CommandFn {
  return async (ctx) => {
    refuseInAgentSession();
    if (opts.sandbox && opts.host !== null) {
      throw invalid(
        "task create: use `--sandbox` for a new sandbox or `--host <name or id>` for an existing computer.",
      );
    }
    if (opts.team !== null && !opts.sandbox) {
      throw invalid(
        "task create: use `--sandbox --team <slug>` to start on a new team sandbox.",
      );
    }
    const input = parseTaskCreateInput(opts);
    const host = opts.host;
    if (
      opts.environmentSelector !== undefined &&
      (!host || opts.team !== null || opts.sandbox)
    )
      throw invalid("Use --environment with --host.");
    // A local invocation resolves its endpoint before reading the replay record.
    const caller = await resolveTaskCaller(host === null && !opts.sandbox);
    const selectedCloud =
      opts.environmentSelector !== undefined
        ? await readTaskCloud(personAuth(caller))
        : null;
    const selectedHost =
      selectedCloud && host !== null
        ? selectTaskHost(await readTaskHosts(selectedCloud), host)
        : null;
    const scoped =
      opts.environmentSelector !== undefined && selectedHost
        ? await selectTaskEnvironment(
            opts.environmentSelector,
            selectedHost,
            caller.userId,
          )
        : null;
    const local = caller.local;
    const readNamed = async (cloud: TaskCloud) => {
      if (host === null) return null;
      return selectedHost ?? selectTaskHost(await readTaskHosts(cloud), host);
    };
    const openPlacement = async (
      cloud: TaskCloud | null,
      named: HostListItem | null,
    ): Promise<TaskPlacement> => {
      if (local !== null) return local;
      if (cloud === null || named === null) {
        throw new Error("Missing task placement");
      }
      const row =
        named.kind === "sandbox" && !scoped
          ? await readyTaskSandbox(cloud, named.hostId, null, input.settings)
          : named;
      return openTaskPlacement(cloud, row);
    };

    if (opts.idempotencyKey === null && !opts.sandbox && !scoped) {
      const ids = mintIds();
      const cloud =
        host === null ? null : await readTaskCloud(personAuth(caller));
      const named = cloud === null ? null : await readNamed(cloud);
      const target = await openPlacement(cloud, named);
      try {
        const settings = await resolveTaskSettings(
          input,
          opts.profile !== null,
          target,
        );
        const send = { settings, ids, caller, target, preview: null };
        const request = buildRequest({
          ...send,
          input,
          opening: {
            messageId: randomUUID(),
            clientActionId: randomUUID(),
            createdAt: Date.now(),
          },
        });
        const outcome = await sendCreate({ ...send, request });
        if (outcome.kind !== "created") throw failureFor(outcome, ids, "");
        return created(
          ids,
          false,
          {
            sandboxName: named?.kind === "sandbox" ? named.displayName : null,
            defaultModel: input.settings.model === null ? settings.model : null,
          },
          null,
        );
      } finally {
        target.close();
      }
    }

    // The request settings collapse omitted and explicitly selected defaults.
    const specifiedOptions = [
      opts.title !== null,
      opts.permissionMode !== null,
      opts.profile !== null,
    ];
    const fingerprintFor = (
      hostId: string | null,
      version: TaskCreateKeyRecord["fingerprintVersion"],
    ): string =>
      fingerprintOf(
        input,
        opts.sandbox
          ? ["sandbox", opts.team]
          : hostId === null
            ? null
            : scoped
              ? [
                  "host",
                  hostId,
                  scoped.target.environmentId,
                  scoped.target.generation,
                ]
              : ["host", hostId],
        version === undefined ? null : specifiedOptions,
      );
    const matchesFingerprint = (
      record: TaskCreateKeyRecord,
      hostId: string | null,
    ): boolean =>
      record.fingerprint === fingerprintFor(hostId, record.fingerprintVersion);
    const implicitKey = opts.idempotencyKey === null;
    // Keep the lookup key stable across fingerprint versions so a rerun can
    // find an unsettled sandbox purchase written by an earlier CLI.
    const key =
      opts.idempotencyKey ??
      (scoped
        ? "environment:" +
          fingerprintOf(
            input,
            ["host", host, opts.environmentSelector ?? null],
            null,
          )
        : "sandbox:" + fingerprintFor(host, undefined));
    const recordPath = taskCreateKeyRecordPath(
      cliTaskCreateKeysDir(config.environment),
      caller.userId,
      key,
    );
    return withTaskCreateKeyLock(
      recordPath,
      keyLockWaitMs(),
      implicitKey && scoped ? "environment" : implicitKey,
      async () => {
        const existing = await readTaskCreateKey(recordPath, Date.now());
        const keyDescription = implicitKey
          ? scoped
            ? "task create"
            : "sandbox create"
          : "--idempotency-key";
        const retryDescription = implicitKey
          ? "Rerunning the same command"
          : "A rerun with this --idempotency-key";
        if (existing.kind === "damaged") {
          const advice = opts.sandbox
            ? sandboxRecoveryAdvice(true)
            : "Check your Task list before deleting the record to retry.";
          throw cliError({
            code: CLI_ERROR_CODES.UNEXPECTED,
            message: `traycer: the record for this ${keyDescription} cannot be read: ${recordPath}. ${advice}`,
            details: null,
            exitCode: 1,
          });
        }
        // Only a scoped opening can be reconstructed exactly. Older intents
        // do not retain the original message identity or confirmed target.
        const retry =
          existing.kind === "intent"
            ? existing.record.environmentReceipt
            : undefined;
        if (
          retry &&
          (!scoped ||
            existing.kind !== "intent" ||
            !matchesFingerprint(existing.record, scoped.execution.hostId))
        )
          throw invalid("Check the selected computer.");
        if (existing.kind === "intent" && !retry) {
          const { sandboxPurchase } = existing.record;
          const advice =
            sandboxPurchase === undefined
              ? `Check your Task list before starting it again; delete ${recordPath} to use the key again.`
              : sandboxRecoveryAdvice(sandboxPurchase);
          throw cliError({
            code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
            message: `traycer: an earlier run with this ${keyDescription} sent Task ${existing.record.taskId} (first agent ${existing.record.agentId}) and never learned whether it was created. ${advice}`,
            details: null,
            exitCode: 1,
          });
        }
        const assertFingerprint = (
          saved: TaskCreateKeyRecord,
          hostId: string | null,
        ): void => {
          if (!matchesFingerprint(saved, hostId)) {
            throw cliError({
              code: CLI_ERROR_CODES.INVALID_ARGUMENT,
              message:
                saved.state === "sandbox"
                  ? "traycer: an earlier sandbox command used different options. Rerun it with the original options to recover that sandbox."
                  : "traycer: this --idempotency-key was used with different options. Use a different key for the Task you want to start.",
              details: null,
              exitCode: 1,
            });
          }
        };
        // Only explicit keys replay completed tasks, using the original destination.
        if (existing.kind === "done" && !implicitKey) {
          const destination = existing.record.destination;
          let replayHostId = host;
          if (destination !== undefined && host !== null) {
            if (
              host !== destination.selector &&
              host !== destination.hostId &&
              selectedHost?.hostId !== destination.hostId
            ) {
              throw invalid(
                "task create: this --idempotency-key was used with a different destination.",
              );
            }
            replayHostId = destination.hostId;
          } else if (
            destination === undefined &&
            host !== null &&
            !matchesFingerprint(existing.record, host)
          ) {
            // Older records contain only a hash of the resolved host.
            replayHostId =
              (await readNamed(await readTaskCloud(personAuth(caller))))
                ?.hostId ?? null;
          }
          assertFingerprint(existing.record, replayHostId);
          return created(
            existing.record,
            true,
            {
              sandboxName: existing.record.sandboxName ?? null,
              defaultModel: existing.record.defaultModel ?? null,
            },
            scoped
              ? await scoped.replay(
                  existing.record.taskId,
                  existing.record.environmentReceipt,
                )
              : null,
          );
        }
        if (existing.kind === "sandbox") {
          assertFingerprint(existing.record, host);
          if (
            existing.record.hostId === null &&
            Date.now() - existing.record.writtenAt > TASK_CREATE_KEY_TTL_MS
          ) {
            throw cliError({
              code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
              message: `traycer: an earlier run may have created ${existing.record.plan.name}. Check your sandbox list. To reuse it, ${sandboxReuseCommand(true)} If it was never created, delete ${recordPath} to start a new attempt.`,
              details: null,
              exitCode: 1,
            });
          }
          const payer = explicitTraycerPayer(opts, input);
          if (
            existing.record.hostId === null &&
            payer !== null &&
            payer !== planPayer(existing.record.plan)
          ) {
            throw cliError({
              code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
              message: `traycer: an earlier run of this command asked another account to pay for ${existing.record.plan.name}. This run bought nothing. Check your sandbox list. To reuse that sandbox, ${sandboxReuseCommand(true)} If it was never created, delete ${recordPath} to start a new attempt.`,
              details: null,
              exitCode: 1,
            });
          }
        }

        const cloud =
          host === null && !opts.sandbox
            ? null
            : (selectedCloud ?? (await readTaskCloud(personAuth(caller))));
        const named = cloud === null ? null : await readNamed(cloud);
        const namedSandbox =
          named?.kind === "sandbox" ? named.displayName : null;
        const fingerprint = {
          fingerprint: fingerprintFor(
            named?.hostId ?? null,
            TASK_CREATE_FINGERPRINT_VERSION,
          ),
          fingerprintVersion: TASK_CREATE_FINGERPRINT_VERSION,
        } as const;
        const ids =
          existing.kind === "sandbox" || existing.kind === "intent"
            ? existing.record
            : mintIds();
        const preview = scoped
          ? retry
            ? await scoped.retry(ids.taskId, retry)
            : await scoped.preview(
                ids.taskId,
                ids.agentId,
                fingerprint.fingerprint,
                ctx.runtime.json,
              )
          : null;
        let sandboxRecord: Extract<
          TaskCreateKeyRecord,
          { state: "sandbox" }
        > | null = null;
        let target: TaskPlacement;
        if (opts.sandbox && cloud !== null) {
          sandboxRecord =
            existing.kind === "sandbox"
              ? existing.record
              : {
                  ...ids,
                  state: "sandbox",
                  ...fingerprint,
                  writtenAt: Date.now(),
                  plan: await planSandboxPurchase(cloud, opts, input, ctx),
                  hostId: null,
                };
          if (existing.kind !== "sandbox") {
            await writeTaskCreateKey(recordPath, sandboxRecord);
          }
          try {
            const accepted =
              sandboxRecord.hostId === null
                ? await createTaskSandbox(
                    cloud,
                    sandboxRecord.plan,
                    ids.taskId,
                    ctx,
                  )
                : null;
            if (accepted !== null) {
              sandboxRecord = { ...sandboxRecord, hostId: accepted.hostId };
              await writeTaskCreateKey(recordPath, sandboxRecord);
            }
            const hostId = sandboxRecord.hostId;
            if (hostId === null) throw new Error("Missing sandbox host");
            target = await openTaskPlacement(
              cloud,
              await readyTaskSandbox(cloud, hostId, accepted, input.settings),
            );
          } catch (error) {
            if (error instanceof TaskSandboxNeedsFreshKeyError) {
              await clearTaskCreateKey(recordPath);
            } else if (error instanceof TaskSandboxCreatedRefusal) {
              await writeTaskCreateKey(recordPath, {
                ...sandboxRecord,
                hostId: error.hostId,
              });
            }
            throw error;
          }
          if (target.teamId !== sandboxRecord.plan.teamId) {
            target.close();
            throw invalid(
              "task create: the sandbox's owner changed. Use another sandbox.",
            );
          }
        } else {
          target = await openPlacement(cloud, named);
        }
        const sandboxPurchase =
          sandboxRecord === null
            ? undefined
            : { hostId: target.hostId, plan: sandboxRecord.plan };
        try {
          const settings = await resolveTaskSettings(
            input,
            opts.profile !== null,
            target,
          ).catch((error: unknown) => {
            if (sandboxPurchase === undefined) throw error;
            const failure = toCliError(error);
            throw cliError({
              code: failure.code,
              message: `${failure.message} No Task was sent. Rerun the same command to reuse the sandbox. To change options, ${sandboxReuseCommand(sandboxPurchase)}`,
              details: failure.details,
              exitCode: failure.exitCode,
            });
          });
          const defaultModel =
            input.settings.model === null ? settings.model : null;
          const opening = retry?.opening ?? {
            messageId: randomUUID(),
            clientActionId: randomUUID(),
            createdAt: Date.now(),
          };
          const request = buildRequest({
            input,
            settings,
            ids,
            caller,
            target,
            preview,
            opening,
          });
          const environmentReceipt = preview
            ? {
                create: preview.create,
                readerCount: preview.readerCount,
                payerName: preview.payerName,
                expiresAtMs: preview.expiresAtMs,
                opening: { ...opening, digest: canonicalJsonSha256(request) },
              }
            : undefined;
          if (
            retry &&
            retry.opening.digest !== environmentReceipt?.opening.digest
          )
            throw invalid("Review the changes and try again.");
          const scopedReceipt = environmentReceipt
            ? { environmentReceipt }
            : {};
          // Durable before the request goes out, so a run that dies after the
          // send leaves a record the next run refuses on. If this write fails the
          // command stops here having sent nothing, and removes the record: the
          // atomic write renames before it flushes the folder, so a late failure
          // can leave an intent the next run would read as a send.
          try {
            if (!retry)
              await writeTaskCreateKey(recordPath, {
                state: "intent",
                ...scopedReceipt,
                ...(sandboxPurchase === undefined ? {} : { sandboxPurchase }),
                taskId: ids.taskId,
                agentId: ids.agentId,
                ...fingerprint,
                writtenAt: Date.now(),
              });
          } catch (error) {
            await (
              sandboxRecord === null
                ? clearTaskCreateKey(recordPath)
                : writeTaskCreateKey(recordPath, sandboxRecord)
            ).catch(() => undefined);
            throw error;
          }
          const outcome = await sendCreate({
            request,
            settings,
            ids,
            caller,
            target,
            preview,
          });
          if (outcome.kind === "not-created") {
            if (retry) throw uncertainTask(ids, retry);
            if (sandboxRecord === null) await clearTaskCreateKey(recordPath);
            else await writeTaskCreateKey(recordPath, sandboxRecord);
            throw failureFor(outcome, ids, "");
          }
          if (outcome.kind === "unknown") {
            if (preview) throw uncertainTask(ids, preview);
            const advice =
              sandboxPurchase === undefined
                ? `${retryDescription} refuses until you check your Task list and delete ${recordPath}.`
                : sandboxRecoveryAdvice(sandboxPurchase);
            throw failureFor(outcome, ids, ` ${advice}`);
          }
          const sandboxName = sandboxRecord?.plan.name ?? namedSandbox;
          if (outcome.kind === "created-opening-failed") {
            if (preview) throw failureFor(outcome, ids, "");
            if (implicitKey) {
              await clearTaskCreateKey(recordPath).catch(() => undefined);
            } else {
              await writeTaskCreateKey(recordPath, {
                taskId: ids.taskId,
                agentId: ids.agentId,
                state: "done",
                ...scopedReceipt,
                ...(named === null || host === null
                  ? {}
                  : { destination: { selector: host, hostId: named.hostId } }),
                ...(sandboxName === null ? {} : { sandboxName }),
                ...(defaultModel === null ? {} : { defaultModel }),
                ...fingerprint,
                writtenAt: Date.now(),
              }).catch(() => undefined);
            }
            throw failureFor(outcome, ids, "");
          }
          try {
            if (implicitKey) {
              await clearTaskCreateKey(recordPath);
            } else {
              await writeTaskCreateKey(recordPath, {
                taskId: ids.taskId,
                agentId: ids.agentId,
                state: "done",
                ...scopedReceipt,
                ...(named === null || host === null
                  ? {}
                  : { destination: { selector: host, hostId: named.hostId } }),
                ...(sandboxName === null ? {} : { sandboxName }),
                ...(defaultModel === null ? {} : { defaultModel }),
                ...fingerprint,
                writtenAt: Date.now(),
              });
            }
          } catch {
            // A failed explicit write may have renamed the completed record before
            // it failed to flush. Read it back before giving retry advice.
            const after = await readTaskCreateKey(recordPath, Date.now()).catch(
              () => null,
            );
            if (after?.kind === "done" && !implicitKey) {
              throw cliError({
                code: CLI_ERROR_CODES.UNEXPECTED,
                message: `traycer: Task ${ids.taskId} (first agent ${ids.agentId}) was created; a rerun with this --idempotency-key reports it.`,
                details: { taskId: ids.taskId, agentId: ids.agentId },
                exitCode: 1,
              });
            }
            if (after?.kind === "intent") {
              const advice =
                sandboxPurchase === undefined
                  ? `${retryDescription} refuses until you check your Task list and delete ${recordPath}.`
                  : "Keep this record and open the Task using the ID above.";
              throw cliError({
                code: CLI_ERROR_CODES.UNEXPECTED,
                message: `traycer: Task ${ids.taskId} (first agent ${ids.agentId}) was created, but the record for this ${keyDescription} could not be updated. ${advice}`,
                details: { taskId: ids.taskId, agentId: ids.agentId },
                exitCode: 1,
              });
            }
            // Unreadable: it may read done, so deleting it is not advice.
            throw cliError({
              code: CLI_ERROR_CODES.UNEXPECTED,
              message: `traycer: Task ${ids.taskId} (first agent ${ids.agentId}) was created, but the record for this ${keyDescription} at ${recordPath} could not be read back. Do not start this Task again.`,
              details: { taskId: ids.taskId, agentId: ids.agentId },
              exitCode: 1,
            });
          }
          return created(ids, false, { sandboxName, defaultModel }, preview);
        } finally {
          target.close();
        }
      },
    );
  };
}

/**
 * Who starts the Task: the person signed in with `traycer login`, or, for a
 * Task on a machine whose sign-in is managed, the account its managed door
 * confirms. `local` is this machine's placement when the Task stays here.
 */
interface TaskCaller {
  readonly userId: string;
  readonly managedTeam: boolean;
  readonly auth: HostAuth | null;
  readonly local: TaskPlacement | null;
}

async function resolveTaskCaller(localTask: boolean): Promise<TaskCaller> {
  // Another computer or a new sandbox is chosen and paid for by a person:
  // there `resolveHostAuth` refuses a managed sign-in.
  if (localTask && isManagedSignIn()) {
    const endpoint = await resolveManagedEndpoint();
    const actor = await readManagedActor(endpoint, null);
    return {
      userId: actor.userId,
      managedTeam: actor.kind === "team",
      auth: null,
      local: managedLocalTaskPlacement(endpoint, actor.userId),
    };
  }
  const auth = await resolveHostAuth("required");
  if (auth === null) {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
      message: "traycer: not signed in - run `traycer login` to authenticate.",
      details: null,
      exitCode: 1,
    });
  }
  return {
    userId: auth.userId,
    managedTeam: false,
    auth,
    local: localTask
      ? localTaskPlacement(await resolveEndpoint(), auth, null, auth.userId)
      : null,
  };
}

/** What a new sandbox would be, and who pays for it. */
async function planSandboxPurchase(
  cloud: TaskCloud,
  opts: Pick<TaskCreateOptions, "team" | "profile">,
  input: TaskCreateInput,
  ctx: CommandContext,
): Promise<TaskSandboxPlan> {
  const { settings } = input;
  const plan = await planTaskSandbox(cloud, opts.team, settings, ctx.output);
  if (plan.teamId === null)
    return { ...plan, account: namedTraycerAccount(settings) ?? undefined };
  // The team pays on its own sandbox, which would refuse the Task once bought.
  const payer = explicitTraycerPayer(opts, input);
  if (payer !== null && payer !== planPayer(plan))
    throw invalid(
      "task create: the team pays for Traycer on its own sandbox. Omit --profile, or omit --team to have another account pay.",
    );
  return plan;
}

/** The account `--profile` asks to pay for Traycer; `null` when it asks for none. */
function explicitTraycerPayer(
  opts: Pick<TaskCreateOptions, "profile">,
  { settings }: TaskCreateInput,
): string | null {
  return settings.harnessId === "traycer" && opts.profile !== null
    ? traycerProfileIdForAccount(
        namedTraycerAccount(settings) ?? { type: "PERSONAL" },
      )
    : null;
}

function planPayer(plan: TaskSandboxPlan): string {
  return traycerProfileIdForAccount(
    plan.teamId === null
      ? (plan.account ?? { type: "PERSONAL" })
      : { type: "TEAM", teamId: plan.teamId },
  );
}

function personAuth(caller: TaskCaller): HostAuth {
  if (caller.auth === null) throw new Error("Missing personal sign-in");
  return caller.auth;
}

// A rail, not a boundary: an agent that holds this shell also holds the
// stored sign-in. It points an agent at the tool, which carries the per-agent
// rate cap, rather than at a shell loop.
function refuseInAgentSession(): void {
  if (readAgentId(null) === null && readEpicId(null) === null) return;
  throw cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message:
      "traycer: task create starts a Task as the person signed in at this shell, and this is an agent session (TRAYCER_AGENT_ID or TRAYCER_EPIC_ID is set). An agent starts a Task with its traycer_create_task tool.",
    details: null,
    exitCode: 1,
  });
}

function parseTaskCreateInput(opts: TaskCreateOptions): TaskCreateInput {
  if (opts.message.trim().length === 0) {
    throw invalid("task create: --message must not be empty.");
  }
  if (opts.harness === null) {
    throw invalid("task create: --harness is required.");
  }
  const settings = parseUserInput(
    chatRunSettingsSchema.extend({
      model: chatRunSettingsSchema.shape.model.nullable(),
    }),
    {
      ultracode: false,
      harnessId: opts.harness,
      model: opts.model,
      permissionMode: opts.permissionMode ?? "full_access",
      reasoningEffort: opts.reasoningEffort,
      serviceTier: null,
      // Epic Mode was removed from the product; the protocol still carries the
      // field, so every create states the one remaining mode.
      agentMode: "regular",
      profileId:
        opts.profile === null || opts.profile === "ambient"
          ? null
          : opts.profile,
    },
  );
  return {
    title: opts.title ?? "",
    message: opts.message,
    workspaces: opts.workspaces.map((workspace) =>
      requireAbsoluteWorkspace(workspace, opts.host !== null || opts.sandbox),
    ),
    repos: opts.repos.map(parseRepo),
    settings,
  };
}

// A named target may use a different OS; let that host interpret its paths.
function requireAbsoluteWorkspace(
  rawPath: string,
  explicitTarget: boolean,
): string {
  if (explicitTarget) {
    if (/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(rawPath)) {
      return rawPath;
    }
    if (path.posix.isAbsolute(rawPath)) return rawPath;
    throw invalid(
      "task create: every --workspace must be an absolute path on the selected computer.",
    );
  }
  if (!path.isAbsolute(rawPath)) {
    throw invalid("task create: every --workspace must be an absolute path.");
  }
  return path.resolve(rawPath);
}

function parseRepo(raw: string): { owner: string; repo: string } {
  const parts = raw.split("/");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    throw invalid("task create: every --repo must be owner/repo.");
  }
  return { owner: parts[0], repo: parts[1] };
}

function invalid(message: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message: `traycer: ${message}`,
    details: null,
    exitCode: 1,
  });
}

function mintIds(): TaskIds {
  return { taskId: randomUUID(), agentId: randomUUID() };
}

function sandboxRecoveryAdvice(purchase: TaskSandboxPurchase | true): string {
  return `Check your Task list. If the Task is absent, ${sandboxReuseCommand(purchase)} Keep this recovery record.`;
}

function sandboxReuseCommand(purchase: TaskSandboxPurchase | true): string {
  const existing =
    purchase === true
      ? "`--host` followed by the sandbox ID from your sandbox list"
      : `\`--host ${purchase.hostId}\` to reuse ${purchase.plan.name}`;
  return `omit \`--team\` and replace \`--sandbox\` with ${existing}. Use a fresh \`--idempotency-key\` and reuse that key for any retry.`;
}

// Of what the person asked for, so a rerun of the same schedule slot matches
// and a changed one is refused; never of the ids a run mints.
function fingerprintOf(
  input: TaskCreateInput,
  placement: readonly (string | null)[] | null,
  specifiedOptions: readonly boolean[] | null,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.title,
        input.message,
        input.workspaces,
        input.repos.map((repo) => `${repo.owner}/${repo.repo}`),
        input.settings,
        ...(placement === null ? [] : [placement]),
        ...(specifiedOptions === null ? [] : [specifiedOptions]),
      ]),
    )
    .digest("hex");
}

/**
 * Nobody chose, so the host's default: its Terminal login, or the provider's
 * first enabled, signed-in profile when that login shows signed out. The CLI
 * has no GUI account-pick memory. `--profile ambient` never
 * moves. Applied to what is sent, never to the fingerprint.
 */
async function withDefaultAccount(
  settings: PendingSettings,
  profileNamed: boolean,
  target: TaskPlacement,
): Promise<PendingSettings> {
  if (settings.harnessId === "traycer")
    return await withTraycerAccount(settings, profileNamed, target);
  if (profileNamed) return settings;
  const providerId = providerIdFromHarnessOrProviderName(settings.harnessId);
  if (providerId === null) return settings;
  let providers: readonly ProviderCliState[];
  try {
    const response = await target.request(
      "providers.list",
      { native: null },
      PLAIN_DISPATCH,
    );
    providers = response.providers;
  } catch {
    return settings;
  }
  const provider = providers.find((entry) => entry.providerId === providerId);
  const profileId =
    provider === undefined
      ? null
      : defaultProfileForSignedOutTerminal(provider, null);
  return profileId === null ? settings : { ...settings, profileId };
}

/**
 * A Traycer chat names who pays for it: Personal for `--profile ambient`, and
 * with no `--profile` the account its first message is charged to. Left
 * unnamed for a host that reads none, and where a team's computer answers for
 * itself which team that is.
 */
async function withTraycerAccount(
  settings: PendingSettings,
  profileNamed: boolean,
  target: TaskPlacement,
): Promise<PendingSettings> {
  if (settings.profileId !== null) return settings;
  const scope = await target
    .request(
      "providers.list",
      { native: null },
      { ...PLAIN_DISPATCH, requiredHostMethodVersion: TRAYCER_ACCOUNTS_FLOOR },
    )
    .then(
      ({ traycerProfileScope }) => {
        // A team's computer that is still learning which team it is for.
        if (profileNamed && traycerProfileScope === undefined)
          throw payersNotKnownYet();
        return traycerProfileScope;
      },
      (error: unknown) => {
        // Sent unnamed, a Task asked to be paid by Personal could be charged to
        // the team. Only a host known to read no account gets it that way.
        const failure = toCliError(hostRpcToCliError(error));
        if (profileNamed && failure.code !== CLI_ERROR_CODES.HOST_INCOMPATIBLE)
          throw failure;
        return undefined;
      },
    );
  if (scope === undefined) return settings;
  if (profileNamed)
    return {
      ...settings,
      profileId: traycerProfileIdForAccount({ type: "PERSONAL" }),
    };
  const account = targetAccount(target);
  return scope === "owner-team" && account.type === "PERSONAL"
    ? settings
    : { ...settings, profileId: traycerProfileIdForAccount(account) };
}

function targetAccount(target: TaskPlacement): AccountContext {
  return target.teamId === null
    ? { type: "PERSONAL" }
    : { type: "TEAM", teamId: target.teamId };
}

/** The account a Traycer chat's settings name; `null` when they name none. */
function namedTraycerAccount(settings: PendingSettings): AccountContext | null {
  return settings.harnessId === "traycer" && settings.profileId !== null
    ? accountForTraycerProfileId(settings.profileId)
    : null;
}

async function resolveTaskSettings(
  input: TaskCreateInput,
  profileNamed: boolean,
  target: TaskPlacement,
): Promise<RequestSettings> {
  const settings = await withDefaultAccount(
    input.settings,
    profileNamed,
    target,
  );
  if (settings.model !== null) return { ...settings, model: settings.model };
  const response = await requestPlacedModelCatalog(
    target,
    {
      epicId: null,
      senderAgentId: null,
      harnessId: settings.harnessId,
      // Every Traycer account lists the same models.
      profileId:
        namedTraycerAccount(settings) === null
          ? (settings.profileId ?? undefined)
          : undefined,
      defaultModelFor: { workingDirectory: input.workspaces[0] ?? null },
    },
    {
      ...PLAIN_DISPATCH,
      requiredHostMethodVersion:
        AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
    },
  );
  const selected = parseCanonicalHostResponse(
    "agent.listHarnessModels",
    listHarnessModelsResponseSchema,
    response,
  );
  if (selected.defaultModel === undefined) throw invalidHostResponseError();
  return { ...settings, model: selected.defaultModel };
}

/** A host that reads who pays from a chat meets the other two as well. */
function createFloor(
  target: TaskPlacement,
  named: AccountContext | null,
): RequiredHostMethodVersion {
  if (named !== null) return TRAYCER_ACCOUNTS_FLOOR;
  return target.teamId === null
    ? LOCAL_FIRST_CREATE_FLOOR
    : { method: "epic.create", version: { major: 1, minor: 3 } };
}

function uncertainTask(ids: TaskIds, receipt: TaskEnvironmentReceipt) {
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: "Check your Task list before starting it again.",
    details: {
      kind: "unknown",
      taskId: ids.taskId,
      agentId: ids.agentId,
      operationId: receipt.create.operation.operationId,
    },
    exitCode: 1,
  });
}

interface CreateSend {
  settings: RequestSettings;
  ids: TaskIds;
  caller: TaskCaller;
  target: TaskPlacement;
  preview: TaskEnvironmentPreview | null;
}

function buildRequest({
  input,
  settings,
  ids,
  caller,
  target,
  preview,
  opening,
}: CreateSend & {
  input: TaskCreateInput;
  opening: { messageId: string; clientActionId: string; createdAt: number };
}): EpicCreateRequest {
  const named = namedTraycerAccount(settings);
  const now = opening.createdAt;
  return {
    ...(preview ? { target: preview.create } : {}),
    epic: {
      id: ids.taskId,
      title: input.title,
      initialUserPrompt: input.message,
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "todo",
      createdAt: now,
      updatedAt: now,
      createdBy: target.createdBy,
      version: CURRENT_EPIC_VERSION,
    },
    repoIdentifiers: [...input.repos],
    workspaces: input.workspaces.map((workspacePath) => ({ workspacePath })),
    chat: {
      chatId: ids.agentId,
      parentId: null,
      hostId: target.hostId,
      // Stored untitled, as the composer stores it; the host titles it.
      title: "",
      workspaceMode: input.workspaces.length === 0 ? "folderless" : "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: opening.messageId,
        clientActionId: opening.clientActionId,
        content: plainTextPromptContent(input.message),
        sender: { type: "user", userId: caller.userId },
        settings,
        accountContext: named ?? targetAccount(target),
        sentFromHostId: target.sentFromHostId,
      },
    },
    owner:
      target.teamId === null ? null : { kind: "team", teamId: target.teamId },
  };
}

async function sendCreate({
  request,
  settings,
  ids,
  caller,
  target,
  preview,
}: CreateSend & { request: EpicCreateRequest }): Promise<CreateOutcome> {
  const named = namedTraycerAccount(settings);
  if (preview) {
    try {
      verifyTaskTarget(preview, target.hostId, target.teamId);
      if (
        named &&
        (named.type === "TEAM" ? named.teamId : null) !== target.teamId
      )
        throw invalid("Review the changes and try again.");
    } catch (error) {
      return { kind: "not-created", error };
    }
  }
  const dispatch: HostRpcDispatch = {
    responseTimeoutMs: null,
    requiredHostMethodVersion: preview
      ? { method: "epic.create", version: { major: 1, minor: 8 } }
      : createFloor(target, named),
    signal: null,
    // One transport attempt. A retry after a send whose answer was lost can
    // come back as the typed refusal, which is DATA, and data carries no
    // trace of the earlier send: read as "nothing was created", it would
    // clear the key record of a create the first attempt may have committed.
    // With one attempt, a refusal answers the only request that went out.
    failFast: true,
    // A refreshed sign-in is sent again only when the host refused the open
    // frame, before any request went out: a send that ended UNAUTHORIZED may
    // have reached the host, so that UNAUTHORIZED comes back here and keeps
    // the record.
    reauthenticate: "before-request",
    // Scoped retries keep this id and the original opening message.
    idempotencyKey: ids.taskId,
  };
  let response: unknown;
  try {
    response = await target.request("epic.create", request, dispatch);
  } catch (error) {
    if (preview && error instanceof HostMethodVersionUnsatisfiedError)
      return {
        kind: "not-created",
        error: unsupported(error.requirement.method),
      };
    return creationRuledOut(error, caller.managedTeam)
      ? { kind: "not-created", error: hostRpcToCliError(error) }
      : { kind: "unknown", error: hostRpcToCliError(error) };
  }
  try {
    const parsed = parseCanonicalHostResponse(
      "epic.create",
      createEpicResponseSchemaV18,
      response,
    );
    if (parsed.refusal !== undefined) {
      const { kind, message, remedy } = parsed.refusal;
      // A mismatch means a different request already holds these ids, so a
      // Task may exist under them. Every other pre-intent refusal made nothing.
      const mismatch = kind === "mismatch";
      const error = cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: `traycer: ${mismatch ? "the host holds a different request under these ids." : "the host did not create the Task."} ${message} ${remedy}`,
        details: { refusal: kind },
        exitCode: 1,
      });
      return mismatch
        ? { kind: "unknown", error }
        : { kind: "not-created", error };
    }
    if (
      preview &&
      parsed.intent?.step.kind !== "task-refused" &&
      parsed.intent?.step.kind !== "abandoned"
    ) {
      const home = taskHomeSchema.safeParse(parsed.home);
      if (
        !home.success ||
        home.data.taskId !== ids.taskId ||
        home.data.homeEnvironmentId !==
          preview.create.operation.target.environmentId ||
        !preview.current()
      )
        return { kind: "unknown", error: invalidHostResponseError() };
    }
    if (parsed.intent !== undefined) {
      const { step } = parsed.intent;
      switch (step.kind) {
        case "delivered":
          return { kind: "created" };
        case "chat-committed":
          if (step.retry === null) {
            return { kind: "created" };
          }
          return {
            kind: "created-opening-failed",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: `traycer: the Task was created, and its opening message is waiting to be sent. ${step.retry.message}`,
              details: { step: step.kind, retryReason: step.retry.reason },
              exitCode: 1,
            }),
          };
        case "task-refused": {
          if (preview && step.code === "denied")
            return { kind: "not-created", error: denied() };
          const detail =
            step.remedy === null
              ? step.message
              : `${step.message} ${step.remedy}`;
          return {
            kind: "not-created",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: `traycer: the host did not create the Task. ${detail}`,
              details: { step: step.kind, code: step.code },
              exitCode: 1,
            }),
          };
        }
        case "abandoned":
          return {
            kind: "not-created",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: `traycer: the host did not create the Task. ${step.message}`,
              details: { step: step.kind, reason: step.reason },
              exitCode: 1,
            }),
          };
        case "awaiting-sign-in": {
          if (isEpicCreateIntentChatCommitted(step)) {
            return {
              kind: "created-opening-failed",
              error: cliError({
                code: CLI_ERROR_CODES.HOST_BUSY,
                message:
                  "traycer: the Task was created, and its opening message is waiting for sign-in. Sign back in with the original account to finish sending it.",
                details: { step: step.kind },
                exitCode: 1,
              }),
            };
          }
          return {
            kind: "unknown",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message:
                "traycer: the host accepted the Task request and is waiting to finish it. Sign back in with the original account and retry with the same key.",
              details: { step: step.kind },
              exitCode: 1,
            }),
          };
        }
        case "creating-task":
        case "committing-chat": {
          const detail =
            step.retry?.message ??
            "Retry with the same key once the service is ready.";
          return {
            kind: "unknown",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: `traycer: the host accepted the Task request and is waiting to finish it. ${detail}`,
              details: { step: step.kind },
              exitCode: 1,
            }),
          };
        }
        case "stopped":
        case "refused":
        case "preparation-failed": {
          const detail = step.kind === "stopped" ? step.message : step.reason;
          return {
            kind: "created-opening-failed",
            error: cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: `traycer: the Task was created, and its opening message was not sent. ${detail}`,
              details: { step: step.kind },
              exitCode: 1,
            }),
          };
        }
      }
    }
    return { kind: "created" };
  } catch (error) {
    // An answer this CLI cannot read came from a host that may have
    // committed the create.
    return { kind: "unknown", error };
  }
}

/**
 * A create can commit before its response fails. Only a failure before
 * dispatch or a refusal known to precede creation can release the key.
 */
function creationRuledOut(error: unknown, managedTeam: boolean): boolean {
  if (hostRpcWroteNoRequest(error)) return true;
  if (error instanceof RetryEpisodeOutcomeUnknownError) return false;
  // Refused at a managed door's method gate, before any handler ran.
  if (isManagedDoorRefusal(error)) return true;
  // For a managed team, epic.create checks the write seat before entering
  // the create core. Only the direct answer to this send proves that denial.
  if (
    managedTeam &&
    error instanceof HostRpcError &&
    error.method === "epic.create" &&
    error.code === "E_ROLE_FORBIDDEN"
  ) {
    return isAdmittingAnswer(error) && !mayHaveReachedHost(error);
  }
  // Refused against this connection's manifest, before the request frame.
  if (error instanceof HostMethodVersionUnsatisfiedError) return true;
  if (error instanceof HostTransportFailureError) {
    return !mayHaveReachedHost(error);
  }
  // Request projection fails while the request is being prepared.
  return isRequestVersionProjectionError(error);
}

function failureFor(
  outcome: Exclude<CreateOutcome, { kind: "created" }>,
  ids: TaskIds,
  keyNote: string,
): unknown {
  if (outcome.kind === "not-created") return outcome.error;
  if (outcome.kind === "created-opening-failed") {
    const note = `Task ${ids.taskId} (first agent ${ids.agentId}) was created.`;
    const existingDetails =
      outcome.error.details !== null &&
      typeof outcome.error.details === "object" &&
      !Array.isArray(outcome.error.details)
        ? outcome.error.details
        : {};
    return cliError({
      code: outcome.error.code,
      message: `${outcome.error.message} ${note}`,
      details: {
        ...existingDetails,
        taskId: ids.taskId,
        agentId: ids.agentId,
      },
      exitCode: outcome.error.exitCode,
    });
  }
  const note = `Task ${ids.taskId} (first agent ${ids.agentId}) may have been created.${keyNote}`;
  if (outcome.error instanceof CliError) {
    return cliError({
      code: outcome.error.code,
      message: `${outcome.error.message} ${note}`,
      details: outcome.error.details,
      exitCode: outcome.error.exitCode,
    });
  }
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: `traycer: the create failed after it was sent. ${note}`,
    details: null,
    exitCode: 1,
  });
}

function created(
  ids: TaskIds,
  alreadyCreated: boolean,
  {
    sandboxName,
    defaultModel,
  }: { sandboxName: string | null; defaultModel: string | null },
  preview: (TaskEnvironmentReceipt & { label: string }) | null,
): CommandResult {
  if (preview) {
    const { readerCount, payerName, create, label } = preview;
    return {
      data: {
        taskId: ids.taskId,
        agentId: ids.agentId,
        environmentId: create.operation.target.environmentId,
        hostId: create.execution?.hostId,
        payerName,
        readerCount,
        alreadyCreated,
        operationId: create.operation.operationId,
      },
      human:
        ids.taskId +
        " " +
        ids.agentId +
        "\n" +
        label +
        " · " +
        readerCount +
        (readerCount === 1 ? " reader" : " readers") +
        " · " +
        payerName +
        " pays",
      exitCode: 0,
    };
  }
  const summary = [ids.taskId, ids.agentId, sandboxName]
    .filter((part) => part !== null)
    .join(" ");
  return {
    data: {
      taskId: ids.taskId,
      agentId: ids.agentId,
      alreadyCreated,
      ...(sandboxName === null ? {} : { sandboxName }),
      ...(defaultModel === null ? {} : { model: defaultModel }),
    },
    human:
      defaultModel === null
        ? summary
        : `${summary}\nUsing model ${defaultModel}.`,
    exitCode: 0,
  };
}
