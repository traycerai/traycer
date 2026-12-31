import { MentionOpenButton } from "@/components/chat/mention-open-button";
import { mentionTarget } from "@/components/chat/mention-target";
import {
  Bot,
  CircleDot,
  Folder,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  LayoutDashboard,
  Monitor,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type {
  BrowserTabMentionAttachment,
  MentionAttachment,
} from "@/lib/composer/types";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import { TaskIcon } from "@/components/epics/task-icon";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { CloudChatMark } from "@/components/task-bots/cloud-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useAssistantTaskOwnership } from "@/hooks/epic/use-is-assistant-task";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { BrowserFavicon } from "@/components/epic-canvas/browser-favicon";
import { useLiveBrowserSession } from "@/lib/browser-view/sessions/use-live-browser-session";
import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import { basenameOfPath } from "@/lib/path";
import {
  EpicArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { cn } from "@/lib/utils";
import {
  composerInlineChipClassNames,
  type ComposerInlineChipDensity,
} from "./composer-inline-chip-classnames";

interface ComposerMentionDecoratorProps {
  readonly mention: MentionAttachment;
  readonly density: ComposerInlineChipDensity;
  /** A sent message's `ComposerChipClipboardTwin`; `null` in a prompt box. */
  readonly clipboardTwin: ReactNode;
  /** A sent message's chip opens what it names; a prompt box's does not. */
  readonly openable: boolean;
}

interface DecoratorIconProps {
  readonly mention: MentionAttachment;
  readonly filename: string;
  readonly className: string;
}

function DecoratorIcon({
  className,
  mention,
  filename,
}: DecoratorIconProps): ReactElement {
  if (mention.contextType === "file") {
    return <MaterialFileIcon filename={filename} className={className} />;
  }
  if (mention.contextType === "folder") {
    return (
      <Folder className={cn(className, "text-muted-foreground")} aria-hidden />
    );
  }
  if (mention.contextType === "host") {
    return (
      <Monitor className={cn(className, "text-muted-foreground")} aria-hidden />
    );
  }
  if (mention.contextType === "dashboard-request") {
    return (
      <LayoutDashboard
        className={cn(className, "text-muted-foreground")}
        aria-hidden
      />
    );
  }
  if (mention.contextType === "worktree") {
    return (
      <FolderGit2
        className={cn(className, "text-muted-foreground")}
        aria-hidden
      />
    );
  }
  if (mention.contextType === "epic") {
    return (
      <TaskIcon
        taskId={mention.epicId}
        unknown="task"
        className={cn(className, "text-muted-foreground")}
      />
    );
  }
  if (mention.contextType === "chat" && mention.chatId !== null) {
    return (
      <ChatMentionIcon
        epicId={mention.epicId}
        chatId={mention.chatId}
        className={className}
      />
    );
  }
  if (mention.contextType === "chat" || mention.contextType === "terminal") {
    return (
      <StaticEpicNodeIcon type={mention.contextType} className={className} />
    );
  }
  if (mention.contextType === "bot") {
    return (
      <Bot className={cn(className, "text-muted-foreground")} aria-hidden />
    );
  }
  if (mention.contextType === "github_pull_request") {
    return (
      <GitPullRequest
        className={cn(className, "text-muted-foreground")}
        aria-hidden
      />
    );
  }
  if (mention.contextType === "github_issue") {
    return (
      <CircleDot
        className={cn(className, "text-muted-foreground")}
        aria-hidden
      />
    );
  }
  if ("artifactType" in mention && mention.artifactType !== null) {
    return (
      <EpicArtifactIcon
        epicId={mention.epicId}
        artifactId={mention.artifactId}
        kind={mention.artifactType}
        className={className}
      />
    );
  }
  return (
    <GitBranch className={cn(className, "text-muted-foreground")} aria-hidden />
  );
}

/**
 * A chat mention's icon: the mark its chat wears when the mention names a
 * chat of the task open here; a mention of another task's chat, pasted in,
 * keeps the chat glyph rather than borrow a chat of this task with its id.
 */
function ChatMentionIcon(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly className: string;
}): ReactElement {
  const openEpicId = useMaybeOpenEpicId();
  const assistantOwner = useAssistantTaskOwnership(props.epicId);
  if (assistantOwner === "own") {
    // The mark's pixels are whole only at its own size.
    return <TracyGlyph size="xs" className={cn(props.className, "size-4")} />;
  }
  const glyph = <StaticEpicNodeIcon type="chat" className={props.className} />;
  if (props.epicId !== openEpicId) return glyph;
  return (
    <TaskChatMark
      chat={{ chatId: props.chatId, ownerUserId: null, hostId: null }}
      className={props.className}
      fallback={
        <CloudChatMark
          epicId={props.epicId}
          chatId={props.chatId}
          className={props.className}
          mascotSize="xs"
          fallback={glyph}
        />
      }
    />
  );
}

export function ComposerMentionDecorator({
  clipboardTwin,
  density,
  mention,
  openable,
}: ComposerMentionDecoratorProps): ReactElement {
  if (mention.contextType === "browser-tab") {
    return (
      <BrowserTabMentionDecorator
        density={density}
        mention={mention}
        clipboardTwin={clipboardTwin}
        openable={openable}
      />
    );
  }
  return (
    <StaticMentionDecorator
      density={density}
      mention={mention}
      clipboardTwin={clipboardTwin}
      openable={openable}
    />
  );
}

/**
 * The browser-tab chip resolves LIVE against every open browser-sessions
 * coordinator rather than trusting the attachment's captured title: a
 * tab's title (and even its url) changes as it navigates, so a static chip
 * would go stale the moment the page did. When the tab no longer exists in
 * that live set - closed, or the session gone - the chip falls back to the
 * attachment's captured label and dims, mirroring how `BrowserReferenceChips`
 * degrades a reference whose target is gone rather than erroring.
 *
 * Not the surrounding `BrowserSessionsContext`: inside a chat tile that is
 * bound to a remote host, that context is the TILE host's stream, and the
 * picker legitimately offers tabs from every host with a coordinator.
 */
function BrowserTabMentionDecorator({
  clipboardTwin,
  density,
  mention,
  openable,
}: {
  readonly density: ComposerInlineChipDensity;
  readonly mention: BrowserTabMentionAttachment;
  readonly clipboardTwin: ReactNode;
  readonly openable: boolean;
}): ReactElement {
  const classNames = composerInlineChipClassNames(density);
  const session = useLiveBrowserSession(mention.sessionId);
  const liveTab =
    session?.tabs.find((tab) => tab.tabId === mention.tabId) ?? null;
  const missing = liveTab === null;
  const label = liveTab !== null ? resolveTabTitle(liveTab) : mention.label;
  const tooltip = liveTab !== null ? liveTab.url : mention.url;
  const body = (
    <>
      <BrowserFavicon isolated={false} className={classNames.icon} />
      <span className={classNames.text}>{label}</span>
      {clipboardTwin}
    </>
  );
  return (
    <TooltipWrapper
      label={tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {openable ? (
        <MentionOpenButton
          target={{
            kind: "browser-tab",
            sessionId: mention.sessionId,
            tabId: mention.tabId,
          }}
          title={label}
          className={cn(
            classNames.root,
            missing && "opacity-60 text-muted-foreground",
          )}
          data-composer-chip="mention"
        >
          {body}
        </MentionOpenButton>
      ) : (
        <span
          className={cn(
            classNames.root,
            missing && "opacity-60 text-muted-foreground",
          )}
          data-composer-chip="mention"
          contentEditable={false}
        >
          {body}
        </span>
      )}
    </TooltipWrapper>
  );
}

function StaticMentionDecorator({
  clipboardTwin,
  density,
  mention,
  openable,
}: ComposerMentionDecoratorProps): ReactElement {
  const assistantOwner = useAssistantTaskOwnership(
    "epicId" in mention ? mention.epicId : null,
  );
  if (assistantOwner === "other") {
    // Another person's Tracy in a shared task is plain text: opens nothing,
    // triggers no task lookup, and carries no clipboard token with her ids.
    return <span data-find-include="true">{mentionChipLabel(mention)}</span>;
  }
  const classNames = composerInlineChipClassNames(density);
  const target = openable ? mentionTarget(mention) : null;
  const isPathMention =
    mention.contextType === "file" || mention.contextType === "folder";
  const tooltip = isPathMention
    ? (mention.absolutePath ?? mention.path)
    : mention.description;
  const filename = basenameOfPath(mention.path) || mention.path;
  const body = (
    <>
      <DecoratorIcon
        mention={mention}
        filename={filename}
        className={classNames.icon}
      />
      <span className={classNames.text}>{mentionChipLabel(mention)}</span>
      {clipboardTwin}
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
          className={classNames.root}
          data-composer-chip="mention"
        >
          {body}
        </MentionOpenButton>
      ) : (
        <span
          className={classNames.root}
          data-composer-chip="mention"
          contentEditable={false}
        >
          {body}
        </span>
      )}
    </TooltipWrapper>
  );
}
