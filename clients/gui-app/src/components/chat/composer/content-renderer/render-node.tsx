import { Fragment, type ReactNode } from "react";
import { ImageIcon } from "lucide-react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { SlashCommandChip } from "@/components/chat/composer/nodes/slash-command-chip";
import {
  ComposerChipClipboardTwin,
  SentImageClipboardTwin,
} from "@/components/chat/composer/nodes/composer-chip-clipboard-twin";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import {
  stringValue,
  mentionAttachmentFromAttrs,
  mentionPlainTextFromAttrs,
  numberValue,
  slashCommandLabelFromAttrs,
  slashCommandPlainTextFromAttrs,
} from "@/lib/composer/tiptap-json-content";
import { fallbackImageAttachmentDisplayLabel } from "@/lib/composer/image-attachment-labels";
import { fileAttachmentAttrsOf } from "@/lib/composer/file-attachments";
import { cn } from "@/lib/utils";

import { applyMarks } from "./render-marks";
import {
  StaticFileChip,
  FileAttachmentTranscriptChip,
  MissingFileTranscriptChip,
} from "./file-attachment-transcript-chip";
import type { ComposerContentRenderContext } from "./types";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ownValue } from "@/lib/own-value";
const SKIPPED_NODES = new Set(["attachmentGroup"]);

type NodeRenderer = (
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
) => ReactNode;

function ComposerNodeList(props: {
  readonly nodes: ReadonlyArray<JsonContent>;
  readonly keyPrefix: string;
  readonly context: ComposerContentRenderContext;
}): ReactNode[] {
  return props.nodes.map((node, i) => {
    const nodeKey = `${props.keyPrefix}-${i}`;
    return (
      <RenderedComposerNode
        key={nodeKey}
        node={node}
        nodeKey={nodeKey}
        context={props.context}
      />
    );
  });
}

function renderText(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const text = node.text ?? "";
  const marks = (node.marks ?? []) as {
    type: string;
    attrs?: Record<string, unknown>;
  }[];
  return applyMarks(text, marks, key, context.draft);
}

function renderMention(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const mention = mentionAttachmentFromAttrs(node.attrs);
  if (mention === null) {
    return (
      <span
        key={key}
        className={
          node.attrs?.contextType === "user" ? "comment-mention" : undefined
        }
      >
        {mentionPlainTextFromAttrs(node.attrs)}
      </span>
    );
  }
  return (
    <ComposerMentionDecorator
      key={key}
      mention={mention}
      density={context.profile.inlineChipDensity}
      openable={context.profile.openMentions}
      clipboardTwin={
        context.draft ? null : (
          <ComposerChipClipboardTwin
            node={node}
            text={mentionPlainTextFromAttrs(node.attrs)}
          />
        )
      }
    />
  );
}

function renderSlashCommand(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  return (
    <SlashCommandChip
      key={key}
      // Label, not plain text: a chip picked (or written into a next step) with
      // `$` reads back as `$name` here just as it does in the live composer,
      // while the node it came from still serializes to the canonical `/name`.
      name={slashCommandLabelFromAttrs(node.attrs)}
      density={context.profile.inlineChipDensity}
      clipboardTwin={
        context.draft ? null : (
          <ComposerChipClipboardTwin
            node={node}
            text={slashCommandPlainTextFromAttrs(node.attrs)}
          />
        )
      }
    />
  );
}

function renderImageAttachment(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const id = stringValue(node.attrs?.id);
  const fileName = stringValue(node.attrs?.fileName) ?? "Image";
  const label =
    (id === null ? undefined : context.imageLabelsById.get(id)) ??
    fallbackImageAttachmentDisplayLabel({
      id: id ?? key,
      fileName,
    });
  const classNames = context.profile.inlineChipClassNames;
  return (
    <TooltipWrapper
      label={label.title}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        key={key}
        // "Image#1" is the app's name for it, which every message repeats.
        data-find-skip=""
        aria-label={`Attached ${label.ariaLabel}`}
        className={cn(classNames.root, "text-foreground/90")}
        data-composer-image-atom={context.draft ? "" : undefined}
        data-composer-image-id={id ?? undefined}
        data-composer-chip="image-attachment"
      >
        <ImageIcon className={classNames.mutedIcon} aria-hidden />
        <span className={classNames.text}>{label.inlineLabel}</span>
        {context.draft ? null : (
          <SentImageClipboardTwin node={node} text={label.inlineLabel} />
        )}
      </span>
    </TooltipWrapper>
  );
}

function renderFileAttachment(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const attrs = fileAttachmentAttrsOf(node.attrs);
  const fallbackName = stringValue(node.attrs?.fileName) ?? "File";
  if (context.draft) {
    // Files sit inline. Only the live chip has a remove button.
    return (
      <StaticFileChip
        key={key}
        fileName={fallbackName}
        mediaType={attrs?.mediaType ?? ""}
        size={attrs?.size ?? null}
        classNames={context.profile.inlineChipClassNames}
        clipboardTwin={null}
      />
    );
  }
  return (
    <FileAttachmentTranscriptChip
      key={key}
      attrs={attrs}
      fallbackName={fallbackName}
      classNames={context.profile.inlineChipClassNames}
      clipboardTwin={
        <ComposerChipClipboardTwin
          node={node}
          text={attrs?.fileName ?? fallbackName}
        />
      }
    />
  );
}

function renderUnavailableAttachment(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const named = (stringValue(node.attrs?.fileName) ?? "").trim();
  const fileName = named.length > 0 ? named : "File";
  return (
    <MissingFileTranscriptChip
      key={key}
      fileName={fileName}
      classNames={context.profile.inlineChipClassNames}
      clipboardTwin={<ComposerChipClipboardTwin node={node} text={fileName} />}
    />
  );
}

function renderCodeBlock(
  node: JsonContent,
  key: string,
  context: ComposerContentRenderContext,
): ReactNode {
  const lang =
    typeof node.attrs?.language === "string" ? node.attrs.language : "";
  const text = (node.content ?? []).map((child) => child.text ?? "").join("");
  return context.profile.renderCodeBlock({
    language: lang,
    nodeKey: key,
    text,
  });
}

const RENDERERS: Partial<Record<string, NodeRenderer>> = {
  doc: (node, key, context) => (
    <ComposerNodeList
      nodes={node.content ?? []}
      keyPrefix={key}
      context={context}
    />
  ),
  paragraph: (node, key, context) => {
    const nodes = node.content ?? [];
    // ProseMirror gives empty lines and a final hard break a line box.
    const trailingBreak =
      context.draft &&
      (nodes.length === 0 || nodes.at(-1)?.type === "hardBreak");
    return context.profile.renderParagraph({
      children: (
        <>
          <ComposerNodeList nodes={nodes} keyPrefix={key} context={context} />
          {trailingBreak ? <br /> : null}
        </>
      ),
      nodeKey: key,
    });
  },
  text: renderText,
  hardBreak: (_node, key, context) => context.profile.renderHardBreak(key),
  mention: renderMention,
  slashCommand: renderSlashCommand,
  imageAttachment: renderImageAttachment,
  fileAttachment: renderFileAttachment,
  externalUnavailableAttachment: renderUnavailableAttachment,
  bulletList: (node, key, context) =>
    context.profile.renderBulletList({
      children: (
        <ComposerNodeList
          nodes={node.content ?? []}
          keyPrefix={key}
          context={context}
        />
      ),
      nodeKey: key,
    }),
  orderedList: (node, key, context) =>
    context.profile.renderOrderedList({
      children: (
        <ComposerNodeList
          nodes={node.content ?? []}
          keyPrefix={key}
          context={context}
        />
      ),
      nodeKey: key,
      start: numberValue(node.attrs?.start) ?? 1,
    }),
  listItem: (node, key, context) =>
    context.profile.renderListItem({
      children: (
        <ComposerNodeList
          nodes={node.content ?? []}
          keyPrefix={key}
          context={context}
        />
      ),
      nodeKey: key,
    }),
  codeBlock: renderCodeBlock,
  blockquote: (node, key, context) =>
    context.profile.renderBlockquote({
      children: (
        <ComposerNodeList
          nodes={node.content ?? []}
          keyPrefix={key}
          context={context}
        />
      ),
      nodeKey: key,
    }),
  // A sourced quote reads as a quote; its source rides in the attrs for the
  // coding agent, and the accompanying mention chip is what shows the reader
  // where it came from. Rendering it any louder would double-state that.
  sourcedQuote: (node, key, context) =>
    context.profile.renderBlockquote({
      children: (
        <ComposerNodeList
          nodes={node.content ?? []}
          keyPrefix={key}
          context={context}
        />
      ),
      nodeKey: key,
    }),
};

export function RenderedComposerNode(props: {
  readonly node: JsonContent;
  readonly nodeKey: string;
  readonly context: ComposerContentRenderContext;
}): ReactNode {
  const { context, node, nodeKey } = props;
  const type = node.type ?? "text";
  if (SKIPPED_NODES.has(type)) return null;

  const renderer = ownValue(RENDERERS, type);
  if (renderer !== undefined) return renderer(node, nodeKey, context);

  const children = node.content;
  if (children !== undefined && children.length > 0) {
    return (
      <Fragment key={nodeKey}>
        <ComposerNodeList
          nodes={children}
          keyPrefix={nodeKey}
          context={context}
        />
      </Fragment>
    );
  }
  return null;
}
