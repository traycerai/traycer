import {
  Bot,
  CircleDot,
  File,
  Folder,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Globe2,
  Layers,
} from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ComposerChipClipboardTwin } from "@/components/chat/composer/nodes/composer-chip-clipboard-twin";
import { useComposerChipSelection } from "@/lib/composer/composer-chip-selection";
import { MentionOpenButton } from "@/components/chat/mention-open-button";
import { mentionTarget } from "@/components/chat/mention-target";
import {
  createLegacyMentionAttachment,
  inferPathKind,
} from "@/lib/composer/mentions";
import {
  mentionAttrsFromAttachment,
  mentionPlainTextFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import { splitPromptIntoComposerSegments } from "@/lib/composer/segments";
import type {
  Attachment,
  ComposerPromptSegment,
  MentionAttachment,
} from "@/lib/composer/types";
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
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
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
  const segments = splitPromptIntoComposerSegments(content);
  if (segments.length === 0) return content;
  const mentionsByPath = new Map(
    attachments
      .filter(
        (attachment): attachment is MentionAttachment =>
          attachment.kind === "mention",
      )
      .map((mention) => [mention.path, mention]),
  );
  let offset = 0;
  return withClosingMention(segments, mentionsByPath).flatMap((segment) => {
    const start = offset;
    if (segment.type === "mention") {
      offset += segment.path.length + 1;
      const sent = sentMentionAt(segment.path, mentionsByPath);
      if (sent === null) {
        // A token no attachment names is drawn from its text alone, which
        // cannot tell where it ends or what it names: it opens nothing.
        return [
          <ChatUserMessageMentionChip
            key={`m-${start}-${segment.path}`}
            openable={false}
            mention={createLegacyMentionAttachment(segment.path)}
          />,
        ];
      }
      const chip = (
        <ChatUserMessageMentionChip
          key={`m-${start}-${segment.path}`}
          openable={openMentions}
          mention={sent.mention}
        />
      );
      return sent.after.length === 0
        ? [chip]
        : [chip, <span key={`p-${start}`}>{sent.after}</span>];
    }
    offset += segment.text.length;
    return [<span key={`t-${start}`}>{segment.text}</span>];
  });
}

/** A mention token that ends the text, and the text before it. */
const CLOSING_TOKEN = /(^|\s)@([^\s@]+)$/u;

/**
 * The segments with a last token an attachment names drawn as its mention.
 * The split leaves a token that ends the text as text, as it may still be
 * being typed; a sent message's attachment says it was not.
 */
function withClosingMention(
  segments: ReadonlyArray<ComposerPromptSegment>,
  mentionsByPath: ReadonlyMap<string, MentionAttachment>,
): ReadonlyArray<ComposerPromptSegment> {
  const last = segments.at(-1);
  if (last?.type !== "text") return segments;
  const match = CLOSING_TOKEN.exec(last.text);
  if (match === null || sentMentionAt(match[2], mentionsByPath) === null) {
    return segments;
  }
  const before = last.text.slice(0, match.index + match[1].length);
  return [
    ...segments.slice(0, -1),
    ...(before.length === 0 ? [] : [{ type: "text" as const, text: before }]),
    { type: "mention", path: match[2] },
  ];
}

/** What may follow a mention in a sentence without being part of it. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]$/;

/**
 * The attachment a token names, and the text after it: the whole token when
 * an attachment names it, else the longest one left after dropping the
 * sentence's punctuation from its end, which stays as text.
 */
function sentMentionAt(
  token: string,
  mentionsByPath: ReadonlyMap<string, MentionAttachment>,
): { readonly mention: MentionAttachment; readonly after: string } | null {
  let path = token;
  for (;;) {
    const mention = mentionsByPath.get(path);
    if (mention !== undefined) {
      return { mention, after: token.slice(path.length) };
    }
    if (!TRAILING_PUNCTUATION.test(path)) return null;
    path = path.slice(0, -1);
  }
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
  const target = openable ? mentionTarget(mention) : null;
  const pathKind = mention.pathKind ?? inferPathKind(mention.path);
  // A GitHub mention's `path` is a synthetic token (`github-pr:org/repo#12`),
  // not a filesystem path: taking its basename would read `repo#12`, and
  // showing it as the tooltip would put the raw token in front of the user.
  // Both facts it needs are already on the attachment - the `#12` / `repo#12`
  // label the composer chip used, and the `org/repo#12 · title` description.
  const isGithub = isGithubMentionContextType(mention.contextType);
  const isBrowserTab = mention.contextType === "browser-tab";
  const usesLabel =
    isGithub ||
    isBrowserTab ||
    mention.contextType === "git" ||
    mention.contextType === "worktree" ||
    "epicId" in mention;
  const label = usesLabel
    ? mention.label
    : basenameOfPath(mention.path) || mention.path;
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
      <span className="truncate">{label}</span>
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
  if (mention.contextType === "git") {
    return <GitBranch className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "worktree") {
    return <FolderGit2 className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "epic") {
    return <Layers className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "bot") {
    return <Bot className={MENTION_ICON_CLASS} aria-hidden />;
  }
  // Untinted, unlike the composer row's state-coloured icon: a sent message is
  // a record of what was referenced, and a PR that has merged since would have
  // this chip asserting a state that went stale on the reader.
  if (mention.contextType === "github_pull_request") {
    return <GitPullRequest className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "github_issue") {
    return <CircleDot className={MENTION_ICON_CLASS} aria-hidden />;
  }
  if (mention.contextType === "browser-tab") {
    return <Globe2 className={MENTION_ICON_CLASS} aria-hidden />;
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
  const glyph = (
    <StaticEpicNodeIcon type="chat" className={NODE_MENTION_ICON_CLASS} />
  );
  if (props.epicId !== openEpicId) return glyph;
  return (
    <TaskChatMark
      chat={{ chatId: props.chatId, ownerUserId: null, hostId: null }}
      className={NODE_MENTION_ICON_CLASS}
      mascotSize={14}
      fallback={glyph}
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
