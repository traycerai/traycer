import { CURRENT_EPIC_VERSION } from "@traycer-clients/shared/epic/epic-version";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  isEpicCreateIntentChatCommitted,
  isEpicCreateIntentPreChatPending,
  type CreateChatInitialMessageV15,
  type TaskRepoIdentifier,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  epicCreateOwnerFor,
  landingOwnerRefusal,
  resolveLandingOwner,
} from "@/components/home/composer/landing-owner-model";
import { hashOnlyImageHashes } from "@/lib/composer/image-atoms";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  epicCreateFloor,
  teamCreateRejectionMessage,
} from "@/lib/epic-create-admission";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { DEFER_WORKTREE_PROVISIONING_MINOR } from "@/lib/worktree/defer-worktree-provisioning";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import { orderFoldersPrimaryFirst } from "@/lib/worktree/resolve-primary-path";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  readStagedWorktreeIntent,
  stagedWorktreeIntentIsSuspended,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { Chat, Task } from "../../client";
import {
  forgetImages,
  ImageMissing,
  withImageBytes,
} from "../chat/composer/uploads";
import { CreateRefused, refusedBy, type Remote } from "./creation";
import { confirmFirstMessage } from "./first-message";

type CreateRequest = RequestOfMethod<HostRpcRegistry, "epic.create">;
type CreateResponse = ResponseOfMethod<HostRpcRegistry, "epic.create">;

/** From this version the computer delivers the first message by itself. */
const DELIVERS_OPENING_MINOR = 7;
const TAKES_IMAGE_HASHES_MINOR = 2;

/**
 * One press of Send. A retry sends the same request again, so a task that was
 * made while its answer got lost is found and not made twice.
 */
export interface Launch {
  readonly draftId: string;
  readonly hostId: string;
  readonly request: CreateRequest;
  readonly opening: CreateChatInitialMessageV15;
  /** `opening.settings` with the person's own account, never a stand-in. */
  readonly remembered: ChatRunSettings;
  /** The message as the person typed it, to give back when it is refused. */
  readonly typed: JsonContent;
  readonly intent: WorktreeIntent | null;
  readonly teamSlug: string | null;
  readonly task: Task;
  readonly chat: Chat;
}

export type LaunchAnswer =
  | { readonly kind: "landed" }
  /** The task may or may not exist. Only sending this launch again can tell. */
  | { readonly kind: "pending"; readonly message: string };

function createMinor(remote: Remote): number | null {
  const version = remote.unaryVersion("epic.create");
  return version === null || version.major !== 1 ? null : version.minor;
}

/** Whether the computer finds the pictures it already holds by their hash. */
export function takesPicturesByHash(remote: Remote): boolean {
  const minor = createMinor(remote);
  return minor !== null && minor >= TAKES_IMAGE_HASHES_MINOR;
}

export interface LaunchWorkspace {
  /** Primary first. */
  readonly workspaceFolders: readonly string[];
  readonly worktreeIntent: WorktreeIntent | null;
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
}

/** Where a draft's agent works, or null while its folders are being read. */
export function readLaunchWorkspace(
  hostId: string,
  draftId: string,
): LaunchWorkspace | null {
  const workspace = workspaceOf(draftId);
  const workspaceFolders = orderFoldersPrimaryFirst(
    workspace.folders,
    workspace.primaryPath,
  ).filter((path) => Object.hasOwn(workspace.folderInfoByPath, path));
  const staging = stagingKey(hostId, draftId);
  if (workspaceFolders.length > 0 && stagedWorktreeIntentIsSuspended(staging))
    return null;
  const worktreeIntent = effectiveWorktreeIntent({
    workspace,
    seedIntent: null,
    stagedIntent: readStagedWorktreeIntent(staging),
  });
  return {
    workspaceFolders,
    worktreeIntent,
    workspaceMode: deriveWorkspaceMode(workspaceFolders.length, worktreeIntent),
  };
}

function workspaceOf(draftId: string) {
  return (
    useLandingDraftStore.getState().drafts.find((row) => row.id === draftId)
      ?.workspace ?? { folders: [], folderInfoByPath: {}, primaryPath: null }
  );
}

/** Fixes everything one Send creates. Throws `CreateRefused` when it cannot. */
export function prepareLaunch(input: {
  readonly remote: Remote;
  readonly draftId: string;
  readonly workspace: LaunchWorkspace | null;
  /** The ids of an agent already started for this Send, or null. */
  readonly ids: { readonly epicId: string; readonly chatId: string } | null;
  /** The team that owns the computer. */
  readonly teamId: string | null;
  readonly content: JsonContent;
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  readonly remembered: ChatRunSettings;
}): Launch {
  const { remote, draftId, content, typed, settings } = input;
  const text = extractPlainTextFromComposerJSONContent(content).trim();
  const minor = createMinor(remote);
  const { profile, shareableTeams } = useAuthStore.getState();
  const owner = resolveLandingOwner({
    resolvedHostTeamId: input.teamId,
    teams: shareableTeams,
  });
  if (owner !== null) {
    const refusal = landingOwnerRefusal({
      owner,
      hostEpicCreateVersion: remote.unaryVersion("epic.create"),
      cloudAuthorized: true,
    });
    if (refusal !== null) throw new CreateRefused(refusal);
  }

  if (input.workspace === null)
    throw new CreateRefused("Loading folder metadata");
  const { workspaceFolders, worktreeIntent, workspaceMode } = input.workspace;
  const { folderInfoByPath } = workspaceOf(draftId);
  const repos = new Map<string, TaskRepoIdentifier>();
  for (const path of workspaceFolders) {
    const repo = folderInfoByPath[path]?.repoIdentifier;
    if (repo) repos.set(`${repo.owner}/${repo.repo}`, repo);
  }

  const now = Date.now();
  const epicId = input.ids?.epicId ?? globalThis.crypto.randomUUID();
  const chatId = input.ids?.chatId ?? globalThis.crypto.randomUUID();
  const opening: CreateChatInitialMessageV15 = {
    messageId: globalThis.crypto.randomUUID(),
    clientActionId: globalThis.crypto.randomUUID(),
    content,
    settings,
    sender: { type: "user", userId: remote.userId },
    accountContext: resolveAccountContext(
      useAccountContextStore.getState().accountContext,
      new Set(shareableTeams.map((team) => team.teamId)),
    ),
    sentFromHostId: null,
    ...(hashOnlyImageHashes(content).length > 0
      ? { attachmentsByHash: true }
      : {}),
  };
  const deferred =
    workspaceMode !== "folderless" &&
    minor !== null &&
    minor >= DEFER_WORKTREE_PROVISIONING_MINOR &&
    worktreeIntent?.entries.some((entry) => entry.kind === "worktree") === true;
  return {
    draftId,
    hostId: remote.hostId,
    opening,
    remembered: input.remembered,
    typed,
    intent: worktreeIntent,
    teamSlug: owner?.slug ?? null,
    task: {
      id: epicId,
      kind: "task",
      title: text.replace(/\s+/g, " ").slice(0, 72),
      createdAt: now,
      updatedAt: now,
    },
    chat: {
      id: chatId,
      kind: "bot",
      title: "New bot",
      createdAt: now,
      updatedAt: now,
    },
    request: {
      owner: epicCreateOwnerFor(owner),
      epic: {
        id: epicId,
        title: "",
        initialUserPrompt: text,
        status: "todo",
        createdBy: profile?.email ?? profile?.userName ?? "unknown",
        createdAt: now,
        updatedAt: now,
        version: CURRENT_EPIC_VERSION,
        specCount: 0,
        ticketCount: 0,
        storyCount: 0,
        reviewCount: 0,
      },
      repoIdentifiers: [...repos.values()],
      workspaces: workspaceFolders.map((workspacePath) => ({ workspacePath })),
      chat: {
        chatId,
        hostId: remote.hostId,
        title: "",
        parentId: null,
        workspaceMode,
        worktreeIntent,
        initialMessage: opening,
        ...(deferred ? { deferWorktreeProvisioning: true } : {}),
      },
    },
  };
}

/**
 * Sends a launch, for the first time or again. Throws `CreateRefused` when the
 * computer said no and nothing was made.
 */
export async function sendLaunch(
  remote: Remote,
  launch: Launch,
  again: boolean,
): Promise<LaunchAnswer> {
  let response: CreateResponse;
  try {
    response = await create(remote, launch, again);
    if (response.refusal?.kind === "missing-attachment-bytes") {
      const { opening, request } = launch;
      forgetImages(remote, opening.content);
      const whole = {
        ...opening,
        content: await withImageBytes(opening.content, remote, false),
      };
      delete whole.attachmentsByHash;
      if (request.chat)
        response = await create(
          remote,
          {
            ...launch,
            request: {
              ...request,
              chat: { ...request.chat, initialMessage: whole },
            },
          },
          true,
        );
    }
  } catch (error) {
    // Only a computer that refused the first request asks for the bytes.
    if (error instanceof ImageMissing) throw new CreateRefused(error.message);
    const refused = teamCreateRejectionMessage(error, launch.teamSlug);
    if (refused !== null) throw new CreateRefused(refused);
    if (
      error instanceof HostRpcError &&
      hostWriteFailureOutcome(error, launch.hostId) === "refused"
    )
      throw new CreateRefused(`Couldn't create task. ${error.message}`);
    return {
      kind: "pending",
      message: "Couldn’t confirm task creation. Retry to check.",
    };
  }
  if (response.refusal) throw refusedBy(launch.hostId, response.refusal);
  const step = response.intent?.step;
  if (step === undefined) {
    await deliver(remote, launch, response.initialTurnStarted === true);
    return { kind: "landed" };
  }
  if (isEpicCreateIntentChatCommitted(step)) return { kind: "landed" };
  if (isEpicCreateIntentPreChatPending(step))
    return {
      kind: "pending",
      message:
        step.kind === "awaiting-sign-in"
          ? "Sign back in with the original account to finish creating this task."
          : (step.retry?.message ??
            "Couldn’t finish creating the task yet. Retry to continue."),
    };
  if (step.kind === "task-refused" && step.remedy !== null)
    throw refusedBy(launch.hostId, {
      kind: step.code,
      message: step.message,
      remedy: step.remedy,
    });
  throw new CreateRefused(
    "message" in step ? step.message : "Couldn't create task.",
  );
}

/** Keeps what this task was started with, for its next bot and the next task. */
export function rememberLaunch({ hostId, request, intent }: Launch) {
  if (intent !== null)
    useWorktreeIntentMemoryStore
      .getState()
      .setEpicIntent(request.epic.id, hostId, intent, Date.now());
}

/** Drops the folder choices the launch used up. */
export function releaseStaged(draftId: string) {
  useWorktreeIntentStagingStore
    .getState()
    .clearForAllHosts(stagingKey(null, draftId));
}

function stagingKey(
  hostId: string | null,
  draftId: string,
): WorktreeStagingKey {
  return { surface: "landing", hostId, draftId };
}

function create(remote: Remote, { request, teamSlug }: Launch, again: boolean) {
  return remote.session.sendUnary(
    "epic.create",
    request,
    request.epic.id,
    remote.signal,
    null,
    undefined,
    again,
    epicCreateFloor({
      owner: teamSlug === null ? null : (request.owner ?? null),
      cloudAuthorized: true,
    }),
  );
}

async function deliver(remote: Remote, launch: Launch, started: boolean) {
  const minor = createMinor(remote);
  if (started || (minor !== null && minor >= DELIVERS_OPENING_MINOR)) return;
  await confirmFirstMessage(
    remote,
    launch.request.epic.id,
    launch.chat.id,
    launch.opening,
  ).catch(() => false);
}
