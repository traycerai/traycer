import {
  Bot,
  CircleDot,
  File,
  Folder,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Globe2,
  LayoutDashboard,
  type LucideIcon,
} from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ComposerChipClipboardTwin } from "@/components/chat/composer/nodes/composer-chip-clipboard-twin";
import { useComposerChipSelection } from "@/lib/composer/composer-chip-selection";
import { MentionOpenButton } from "@/components/chat/mention-open-button";
import { mentionTarget } from "@/components/chat/mention-target";
import { sentMessageParts } from "@/components/chat/sent-message-parts";
import {
  inferPathKind,
  mentionChipLabel,
} from "@/lib/composer/mentions/attachments";
import {
  mentionAttrsFromAttachment,
  mentionPlainTextFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import type { Attachment, MentionAttachment } from "@/lib/composer/types";
import { basenameOfPath } from "@/lib/path";
import { cn } from "@/lib/utils";
import { COURIER_PERSON_FILL } from "@/components/courier/courier-cards";
import { COURIER_TAP_RING } from "@/components/courier/use-courier-touch-line";
import { CourierSendingBar } from "@/components/courier/courier-sending-bar";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import {
  EpicArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import { CloudChatMark } from "@/components/task-bots/cloud-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { TaskIcon } from "@/components/epics/task-icon";
import { useAssistantTaskOwnership } from "@/hooks/epic/use-is-assistant-task";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";

const MENTION_ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";
// muted-fill-ok: transcript chip on bg-background, bordered besides
const SENT_CHIP_CLASS =
  "mx-px inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 align-baseline text-ui-sm font-medium text-foreground/90 select-none";
const NODE_MENTION_ICON_CLASS = "size-3.5 shrink-0";

function isGithubMentionContextType(
  contextType: MentionAttachment["contextType"],
): boolean {
  return (
    contextType === "github_pull_request" || contextType === "github_issue"
  );
}

interface ChatUserMessageContentProps {
  readonly content: string;
  readonly attachments: ReadonlyArray<Attachment>;
  /** A mention's chip opens what it names (a sent message, not a sample). */
  readonly openMentions: boolean;
}

/**
 * Renders user-message text with composer-style mention chips. Memoized
 * so the minimap overlay's per-row instance and the bubble's instance
 * skip the segment-split + Map rebuild when their `(content, attachments)`
 * pair is reference-equal across renders.
 */
export const ChatUserMessageContent = memo(ChatUserMessageContentImpl);

function ChatUserMessageContentImpl({
  content,
  attachments,
  openMentions,
}: ChatUserMessageContentProps): ReactNode {
  return sentMessageParts(content, attachments).map((part) => {
    if (part.kind === "text") {
      return <span key={part.start}>{part.text}</span>;
    }
    // Its text alone cannot tell where a mention ends or what it names.
    const openable = openMentions && part.attached;
    return (
      <ChatUserMessageMentionChip
        key={part.start}
        openable={openable}
        mention={part.mention}
      />
    );
  });
}

interface ChatUserMessageMentionChipProps {
  readonly mention: MentionAttachment;
  readonly openable: boolean;
}

interface MentionChipIconProps {
  readonly mention: MentionAttachment;
  readonly pathKind: "file" | "folder";
  readonly filename: string;
}

const ChatUserMessageMentionChip = memo(ChatUserMessageMentionChipImpl);

function ChatUserMessageMentionChipImpl({
  mention,
  openable,
}: ChatUserMessageMentionChipProps): ReactNode {
  useComposerChipSelection();
  const assistantOwner = useAssistantTaskOwnership(
    "epicId" in mention ? mention.epicId : null,
  );
  if (assistantOwner === "other") {
    // Another person's Tracy in a shared task is plain text: opens nothing,
    // triggers no task lookup, and carries no clipboard token with her ids.
    return <span data-find-include="true">{mentionChipLabel(mention)}</span>;
  }
  const target = openable ? mentionTarget(mention) : null;
  const pathKind = mention.pathKind ?? inferPathKind(mention.path);
  // A GitHub mention's `path` is a synthetic token (`github-pr:org/repo#12`),
  // not a filesystem path: showing it as the tooltip would put the raw token in
  // front of the user. The attachment holds the `org/repo#12 · title` instead.
  const isGithub = isGithubMentionContextType(mention.contextType);
  const isBrowserTab = mention.contextType === "browser-tab";
  const filename = basenameOfPath(mention.path) || mention.path;
  const tooltip =
    isGithub ||
    isBrowserTab ||
    mention.contextType === "git" ||
    "epicId" in mention
      ? mention.description
      : (mention.absolutePath ?? mention.path);
  const body = (
    <>
      <MentionChipIcon
        mention={mention}
        pathKind={pathKind}
        filename={filename}
      />
      <span className="truncate">{mentionChipLabel(mention)}</span>
      <MentionClipboardTwin mention={mention} />
    </>
  );
  return (
    <TooltipWrapper
      label={tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {target !== null ? (
        <MentionOpenButton
          target={target}
          title={mention.label}
          className={SENT_CHIP_CLASS}
          data-composer-chip="mention"
        >
          {body}
        </MentionOpenButton>
      ) : (
        <span className={SENT_CHIP_CLASS} data-composer-chip="mention">
          {body}
        </span>
      )}
    </TooltipWrapper>
  );
}

function MentionClipboardTwin({
  mention,
}: {
  readonly mention: MentionAttachment;
}): ReactElement {
  const attrs = mentionAttrsFromAttachment(mention);
  return (
    <ComposerChipClipboardTwin
      node={{ type: "mention", attrs }}
      text={mentionPlainTextFromAttrs(attrs)}
    />
  );
}

/**
 * The kinds with one icon of their own. Untinted, unlike the composer row's
 * state-coloured icon: a sent message is a record of what was referenced, and
 * a PR that has merged since would have this chip asserting a state that went
 * stale on the reader.
 */
const PLAIN_MENTION_ICONS: Partial<
  Record<MentionAttachment["contextType"], LucideIcon>
> = {
  git: GitBranch,
  worktree: FolderGit2,
  "dashboard-request": LayoutDashboard,
  bot: Bot,
  github_pull_request: GitPullRequest,
  github_issue: CircleDot,
  "browser-tab": Globe2,
};

function MentionChipIcon({
  mention,
  pathKind,
  filename,
}: MentionChipIconProps): ReactElement {
  if (mention.contextType === "file") {
    return (
      <MaterialFileIcon filename={filename} className="size-3.5 shrink-0" />
    );
  }
  const PlainIcon = PLAIN_MENTION_ICONS[mention.contextType];
  if (PlainIcon !== undefined) {
    return <PlainIcon className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "epic") {
    return (
      <TaskIcon
        taskId={mention.epicId}
        unknown="task"
        className={MENTION_ICON_CLASS}
      />
    );
  }
  // A chat mention of the open task wears its mark; a terminal or a chat from
  // another task keeps the static node icon.
  if (mention.contextType === "chat" && mention.chatId !== null) {
    return (
      <ChatMentionChipIcon epicId={mention.epicId} chatId={mention.chatId} />
    );
  }
  if (mention.contextType === "chat" || mention.contextType === "terminal") {
    return (
      <StaticEpicNodeIcon
        type={mention.contextType}
        className={NODE_MENTION_ICON_CLASS}
      />
    );
  }
  if ("artifactType" in mention && mention.artifactType !== null) {
    return (
      <EpicArtifactIcon
        epicId={mention.epicId}
        artifactId={mention.artifactId}
        kind={mention.artifactType}
        className={NODE_MENTION_ICON_CLASS}
      />
    );
  }
  if (pathKind === "folder") {
    return <Folder className={MENTION_ICON_CLASS} aria-hidden />;
  }
  return <File className={MENTION_ICON_CLASS} aria-hidden />;
}

/**
 * A chat mention's icon in a plain-text sent message: the mark its chat wears
 * when the mention names a chat of the task open here, matching
 * `ComposerMentionDecorator`.
 */
function ChatMentionChipIcon(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactElement {
  const openEpicId = useMaybeOpenEpicId();
  const assistantOwner = useAssistantTaskOwnership(props.epicId);
  if (assistantOwner === "own") {
    // The mark's pixels are whole only at its own size.
    return <TracyGlyph size="xs" className="size-4 shrink-0" />;
  }
  const glyph = (
    <StaticEpicNodeIcon type="chat" className={NODE_MENTION_ICON_CLASS} />
  );
  if (props.epicId !== openEpicId) return glyph;
  return (
    <TaskChatMark
      chat={{ chatId: props.chatId, ownerUserId: null, hostId: null }}
      className={NODE_MENTION_ICON_CLASS}
      mascotSize={14}
      fallback={
        <CloudChatMark
          epicId={props.epicId}
          chatId={props.chatId}
          className={NODE_MENTION_ICON_CLASS}
          mascotSize={14}
          fallback={glyph}
        />
      }
    />
  );
}

/**
 * The message bubble shared by live turns and passive sample scenes. A bot's
 * conversation fills it instead of outlining it, and draws a message still on
 * its way to the model (`onItsWay`) with a thin bar over its bottom edge,
 * which takes no room.
 */
export function UserMessageBubble({
  children,
  onItsWay = false,
}: {
  readonly children: ReactNode;
  /** Sending, setting up, or waiting for the bot to take it. */
  readonly onItsWay?: boolean;
}) {
  const courierSkin = useCourierSkin();
  if (courierSkin) {
    return (
      <div
        data-courier-highlight-surface="person"
        className={cn(
          // The transparent line sets its text in by as much as the bot's.
          // Positioned for the bar; everything inside sits in the stamp's
          // own positioned frame, so no other box moves with it.
          "relative rounded-4xl border border-transparent px-4 py-3 text-ui leading-normal text-foreground [overflow-wrap:anywhere]",
          COURIER_PERSON_FILL,
          COURIER_TAP_RING,
        )}
      >
        {children}
        {onItsWay ? <CourierSendingBar /> : null}
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-border/50 bg-muted/30 px-4 py-3 text-ui leading-7 text-foreground [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}
