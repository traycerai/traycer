import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  DraftDocument,
  DraftKind,
  DraftWrite,
} from "@traycer/protocol/host";
import {
  draftComposerHeadSchemaV11,
  draftComposerPortableSchemaV11,
  projectDraftRunSettingsV11,
  type DraftComposerHeadV11,
  type DraftComposerPortable,
  type DraftSurfaceKind,
  type DraftTarget,
  type DraftWorkspaceSnapshot,
} from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_DIALECT,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { chatRunSettingsStrictSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { stringValue } from "@traycer/protocol/common/composer-mention-attrs";
import { getBasename, isAbsolutePath } from "@/lib/path/cross-platform-path";
import { composerDisplayPlainText } from "@/lib/composer/composer-display-plain-text";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { StoredInterviewDraft } from "@/stores/composer/interview-draft-store";

const SHA256_HEX = /^[0-9a-f]{64}$/;

type ComposerDraftKind = Extract<
  DraftKind,
  "landing" | "new-chat" | "chat-composer"
>;
type ComposerDraftWrite = Extract<DraftWrite, { kind: ComposerDraftKind }>;

export function blobHashesOfWrite(write: DraftWrite): ReadonlyArray<string> {
  if (write.kind === "interview") return [];
  return write.portable.blobHashes;
}

export function blobHashesOfDocument(
  document: DraftDocument,
): ReadonlyArray<string> {
  if (document.kind === "interview") return [];
  return document.portable.blobHashes;
}

export function blobHashesFromContent(
  content: JsonContent,
): ReadonlyArray<string> {
  const hashes: string[] = [];
  const seen = new Set<string>();
  for (const atom of collectImageAtoms(content)) {
    if (atom.hash === null || !SHA256_HEX.test(atom.hash)) continue;
    if (seen.has(atom.hash)) continue;
    seen.add(atom.hash);
    hashes.push(atom.hash);
  }
  return hashes;
}

export function portableComposerFromLocal(input: {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly runSettings: ChatRunSettings | null;
  readonly closed: boolean;
}): DraftComposerPortable {
  return {
    content: input.content,
    selection: input.selection,
    runSettings: strictRunSettingsOrNull(input.runSettings),
    composerMode: "chat",
    blobHashes: [...blobHashesFromContent(input.content)],
    closed: input.closed,
  };
}

export function strictRunSettingsOrNull(
  settings: ChatRunSettings | null,
): DraftComposerPortable["runSettings"] {
  if (settings === null) return null;
  const parsed = chatRunSettingsStrictSchemaPreUltracode.safeParse(settings);
  return parsed.success ? parsed.data : null;
}

/** The frozen draft carries no request; only its same-line local value can. */
export function runSettingsFromDraftEcho(
  settings: DraftComposerPortable["runSettings"],
  localSettings: ChatRunSettings | null,
): ChatRunSettings | null {
  if (settings === null) return null;
  return {
    ...settings,
    ultracode:
      settings.harnessId === "claude" &&
      localSettings?.harnessId === "claude" &&
      localSettings.ultracode,
  };
}

export function workspaceSnapshotOrNull(
  workspace: LandingDraftWorkspaceSnapshot | null,
): DraftWorkspaceSnapshot | null {
  if (workspace === null) return null;
  return {
    folders: [...workspace.folders],
    folderInfoByPath: { ...workspace.folderInfoByPath },
    primaryPath: workspace.primaryPath,
  };
}

export function composerDraftWrite(input: {
  readonly draftId: string;
  readonly kind: ComposerDraftKind;
  readonly target: DraftTarget;
  readonly revision: number;
  readonly lastTouchedAt: number;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly runSettings: ChatRunSettings | null;
  readonly workspace: LandingDraftWorkspaceSnapshot | null;
  readonly closed: boolean;
  /**
   * Ancestor id on a fork's FIRST write (the row's still-unacknowledged
   * pointer); null on every other write. The session clears the row's
   * pointer on the ACK, so the write plane simply carries what the row has.
   */
  readonly supersedes: string | null;
}): ComposerDraftWrite {
  return {
    draftId: input.draftId,
    kind: input.kind,
    target: input.target,
    revision: input.revision,
    lastTouchedAt: input.lastTouchedAt,
    workspace: workspaceSnapshotOrNull(input.workspace),
    supersedes: input.supersedes,
    portable: portableComposerFromLocal({
      content: input.content,
      selection: input.selection,
      runSettings: input.runSettings,
      closed: input.closed,
    }),
  };
}

/** The cloud's own rule for a node, asked about this node alone. */
function cloudTakesNode(node: JsonContent): boolean {
  const hash = node.type === "imageAttachment" ? node.attrs?.hash : null;
  return draftComposerPortableSchemaV11.safeParse({
    content: { type: "doc", content: [{ ...node, content: undefined }] },
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: typeof hash === "string" ? [hash] : [],
    closed: false,
    annotations: [],
  }).success;
}

/** A mention's plain text can be a whole path, which stays off the cloud. */
function nameWithoutPath(node: JsonContent): string {
  const text = composerDisplayPlainText(node);
  if (node.type !== "mention") return text;
  const name = stringValue(node.attrs?.label) ?? text.replace(/^@/, "");
  return `@${isAbsolutePath(name) ? getBasename(name) : name}`;
}

/**
 * `node` without what only a computer can open: a file is left out, a mention
 * or a command that names a path becomes its visible name.
 */
function cloudNodes(
  node: JsonContent,
  leftOutImages: ReadonlySet<string>,
): readonly JsonContent[] {
  if (node.type === "mention" || node.type === "slashCommand") {
    if (cloudTakesNode(node))
      return typeof node.attrs?.workspacePath === "string"
        ? [{ ...node, attrs: { ...node.attrs, workspacePath: null } }]
        : [node];
    const text = nameWithoutPath(node);
    return text.length === 0 ? [] : [{ type: "text", text }];
  }
  if (node.type === "fileAttachment") return [];
  if (node.type === "imageAttachment") {
    const hash = node.attrs?.hash;
    return cloudTakesNode(node) &&
      !(typeof hash === "string" && leftOutImages.has(hash))
      ? [node]
      : [];
  }
  return node.content === undefined
    ? [node]
    : [
        {
          ...node,
          content: node.content.flatMap((child) => [
            ...cloudNodes(child, leftOutImages),
          ]),
        },
      ];
}

/**
 * A draft as the head of a cloud row no computer owns, or `null` when the
 * cloud cannot hold it. An agent pick that cannot leave this browser is left
 * out: the text matters more.
 */
export function cloudDraftHead(input: {
  readonly surfaceKind: DraftSurfaceKind;
  readonly target: DraftTarget;
  readonly lastTouchedAt: number;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly runSettings: ChatRunSettings | null;
  readonly closed: boolean;
  readonly leftOutImages: ReadonlySet<string>;
}): DraftComposerHeadV11 | null {
  const content = cloudNodes(input.content, input.leftOutImages).at(0);
  if (content === undefined) return null;
  const projected = projectDraftRunSettingsV11(input.runSettings, null, null);
  for (const runSettings of [
    projected.status === "ready" ? projected.settings : null,
    null,
  ]) {
    const head = draftComposerHeadSchemaV11.safeParse({
      dialect: DRAFT_HEAD_DIALECT,
      schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
      kind: "draft",
      surfaceKind: input.surfaceKind,
      lastTouchedAt: input.lastTouchedAt,
      target: input.target,
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content,
        // A caret counts nodes, and some may be gone.
        selection:
          JSON.stringify(content) === JSON.stringify(input.content)
            ? input.selection
            : null,
        runSettings,
        composerMode: "chat",
        blobHashes: [...blobHashesFromContent(content)],
        closed: input.closed,
        annotations: [],
      },
    });
    if (head.success) return head.data;
  }
  return null;
}

export function interviewDraftWrite(input: {
  readonly draftId: string;
  readonly target: DraftTarget;
  readonly revision: number;
  readonly lastTouchedAt: number;
  readonly draft: StoredInterviewDraft;
}): DraftWrite {
  return {
    draftId: input.draftId,
    kind: "interview",
    target: input.target,
    revision: input.revision,
    lastTouchedAt: input.lastTouchedAt,
    workspace: null,
    supersedes: input.draft.supersedes ?? null,
    portable: {
      pageIndex: input.draft.pageIndex,
      // Labels alone are a LEGACY answer, whose settlement must stay
      // neutral - carry the interaction-time evidence too, or a draft
      // silently degrades by crossing the host.
      answers: input.draft.answers.map((answer) => ({
        questionIdentity: answer.questionIdentity,
        selected: [...answer.selected],
        selectedOptionIndices:
          answer.selectedOptionIndices === undefined
            ? undefined
            : [...answer.selectedOptionIndices],
        otherText: answer.otherText,
        otherSelected: answer.otherSelected,
      })),
    },
  };
}

export function requiredChatTarget(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly blockId: string | null;
}): DraftTarget {
  return {
    epicId: input.epicId,
    chatId: input.chatId,
    blockId: input.blockId,
  };
}

export function landingTarget(): DraftTarget {
  return { epicId: null, chatId: null, blockId: null };
}

export function newChatTarget(epicId: string): DraftTarget {
  return { epicId, chatId: null, blockId: null };
}
