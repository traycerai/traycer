import { ChatSenderOverline } from "@/components/chat/chat-message-timestamp";
import { PHONE_COMPOSER_EDITOR_CAP_CLASSNAME } from "./composer/composer-editor-classnames";
import { PendingTaskHosted } from "@/stores/home/opening-registry";
import { use, useState, type CSSProperties } from "react";
import { OpeningConversation } from "@/stores/home/opening-conversation";
import {
  useArrangementValue,
  useReadingWidthStyle,
} from "@/lib/layout-overrides";
import {
  useMinSidebarWidthPx,
  useSidebarWidthPx,
} from "@/stores/epics/left-panel-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import {
  CourierSkinContext,
  useCourierSkin,
} from "@/components/courier/courier-skin-context";
import { CourierStampedBubble } from "@/components/courier/courier-bubble-stamp";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { COURIER_PERSON_BUBBLE_WIDTH } from "@/components/courier/courier-cards";
import { COURIER_STRIP_ROOM } from "@/components/courier/courier-strip-room";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { UserMessageBubble } from "@/components/chat/chat-user-message-content";
import { ComposerArea } from "./composer/composer-shell";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { pendingTasks } from "@/stores/home/pending-task";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { ArrowUp, Bot, Folder } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { useDraftFirstImageFetcher } from "@/lib/attachments/use-draft-image-fetcher";
import { ClampedUserPrompt } from "@/components/chat/clamped-user-prompt";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer";
import type { PendingTask, PendingTaskView } from "@/stores/home/pending-task";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { isMobileApp } from "@/lib/mobile-app";

type Conversation = PendingTask | OpeningConversation;

export function PendingTaskFrame({
  draftId,
  focused,
  children,
}: {
  readonly draftId: string | null;
  readonly focused: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const task = useStore(pendingTasks, (tasks) =>
    draftId === null ? undefined : tasks.get(draftId),
  );
  const hosted = use(PendingTaskHosted);
  const visible = task !== undefined;
  return (
    <>
      {visible && !hosted ? (
        <PendingTaskSurface task={task} focused={focused} />
      ) : null}
      <div className={visible ? "hidden" : "contents"} inert={visible}>
        {children}
      </div>
    </>
  );
}

export function PendingTaskSurface({
  task,
  focused,
}: {
  readonly task: Conversation;
  readonly focused: boolean;
}): ReactNode {
  const view = useStore(
    task.view,
    useShallow((state) => {
      if (state === null) return null;
      const { input: _input, ...conversation } = state;
      return conversation;
    }),
  );
  return view === null ? null : (
    <PendingConversation task={task} view={view} focused={focused} />
  );
}

function PendingConversation({
  task,
  view,
  focused,
}: {
  readonly task: Conversation;
  readonly view: Omit<PendingTaskView, "input">;
  readonly focused: boolean;
}): ReactNode {
  const fetcher = useDraftFirstImageFetcher(
    useLandingImageFetcher(),
    view.hostId,
  );
  const contentRef = useRef<HTMLDivElement>(null);
  const side = useArrangementValue("sidebarSide");
  const reading = useReadingWidthStyle();
  const sidebar = <OpeningSidebar />;
  const expanded = useStore(view.expansion);
  const last = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (focused && (expanded || view.queued.length > 0))
      last.current?.scrollIntoView({ block: "nearest" });
  }, [focused, expanded, view.queued]);
  return (
    <CourierSkinContext value={!view.toolbar.detailed}>
      <div className="task-ground-scope canvas-token-scope flex min-h-0 w-full flex-1 bg-canvas text-canvas-foreground">
        {side === "left" ? sidebar : null}
        <section
          aria-label="Task conversation"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <div className="box-content flex h-10 shrink-0 items-center border-b text-ui-sm max-md:h-11">
            <div className="flex h-full items-center gap-2 border-t-2 border-primary bg-foreground/5 px-3">
              <Bot className="size-4" />
              New bot
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 [scrollbar-gutter:stable] max-md:pt-3">
            <div
              className={cn(
                "mx-auto flex w-full flex-col gap-3",
                reading.className,
              )}
              style={{ maxWidth: reading.maxWidth }}
            >
              {view.toolbar.detailed ? null : (
                <div className="pt-2 pb-1.5 text-center text-ui-xs text-muted-foreground">
                  {courierDayLabel(view.sentAt, view.sentAt)}
                </div>
              )}
              <OpeningBubble sentAt={view.sentAt} failed={view.failed}>
                <AttachmentStrip
                  content={view.content}
                  onRemoveImage={null}
                  fetcher={fetcher}
                  sessionObjectUrl={sessionObjectUrl}
                  gallery
                  uploading={view.uploading}
                />
                <ClampedUserPrompt
                  expansion={view.expansion}
                  contentRef={contentRef}
                  findUnitId={undefined}
                  plainText={false}
                >
                  <ComposerContentRenderer
                    content={view.content}
                    variant={undefined}
                    className={
                      view.toolbar.detailed ? undefined : "gap-2 leading-normal"
                    }
                    testId={undefined}
                  />
                </ClampedUserPrompt>
              </OpeningBubble>
              {view.failed && !(task instanceof OpeningConversation) ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span role="alert" className="text-ui-sm text-destructive">
                    {view.imageError ??
                      view.deliveryError ??
                      "Couldn’t confirm delivery."}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => task.edit()}
                  >
                    Edit draft
                  </Button>
                  <Button size="sm" onClick={() => task.retry()}>
                    {view.imageError === undefined ? "Retry" : "Retry upload"}
                  </Button>
                </div>
              ) : (
                <span role="status" className="sr-only">
                  Sending
                </span>
              )}
              {view.queued.map((message) => (
                <OpeningBubble
                  key={message.messageId}
                  sentAt={view.sentAt}
                  failed={false}
                >
                  <p className="whitespace-pre-wrap wrap-anywhere">
                    {message.text}
                  </p>
                  <span className="sr-only">Queued</span>
                </OpeningBubble>
              ))}
              <div ref={last} className="h-3" />
            </div>
          </div>
          <div className="overflow-hidden px-4 pb-safe-bottom-gutter [scrollbar-gutter:stable]">
            <div
              className={cn("mx-auto w-full", reading.className)}
              style={{ maxWidth: reading.maxWidth }}
            >
              <PendingFollowUp
                task={task}
                focused={focused}
                model={view.toolbar.model}
              />
              <div className="mt-3 flex h-7.5 items-center gap-3 truncate px-2 text-ui-sm text-muted-foreground">
                {view.toolbar.host}
                {view.toolbar.folder ? (
                  <>
                    <Folder className="size-3.5 shrink-0" />
                    <span className="truncate">{view.toolbar.folder}</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </section>
        {side === "right" ? sidebar : null}
      </div>
    </CourierSkinContext>
  );
}

function OpeningSidebar(): ReactNode {
  const mobile = useIsMobileViewport();
  const collapsed = useArrangementValue("sidebarStartCollapsed");
  const width = Math.max(useSidebarWidthPx(), useMinSidebarWidthPx());
  return mobile ? null : (
    <aside
      aria-hidden
      className={cn(
        "shrink-0 overflow-hidden bg-background text-ui-sm",
        collapsed ? "w-12" : "max-w-[50vw]",
      )}
      style={collapsed ? undefined : { width }}
    >
      {collapsed ? (
        <Bot className="mx-auto mt-3 size-4" />
      ) : (
        <>
          <div className="flex h-10 items-center px-4 font-medium">
            Untitled task
          </div>
          <div className="flex h-10 items-center border-b px-4">
            <Bot className="size-4" />
          </div>
          <div className="px-4 py-2 text-ui-xs text-muted-foreground">BOTS</div>
          <div className="mx-2 flex items-center gap-2 rounded-lg bg-foreground/5 px-3 py-3">
            <Bot className="size-4" />
            New bot
          </div>
        </>
      )}
    </aside>
  );
}

function OpeningBubble({
  sentAt,
  failed,
  children,
}: {
  readonly sentAt: number;
  readonly failed: boolean;
  readonly children: ReactNode;
}) {
  const touch = useCourierTouchLine();
  const courier = useCourierSkin();
  return (
    <div className="flex w-full min-w-0 flex-col items-end gap-1.5">
      {courier ? null : (
        <ChatSenderOverline
          label="You"
          sentAt={sentAt}
          stamped
          instanceId="opening-prompt"
        />
      )}
      <div
        className={cn(
          "relative min-w-0 self-end",
          !courier && "max-w-full",
          courier && (touch ? "max-w-[86%]" : COURIER_PERSON_BUBBLE_WIDTH),
        )}
        style={{ "--courier-strip-room": COURIER_STRIP_ROOM } as CSSProperties}
        data-courier-bubble-box=""
      >
        <UserMessageBubble onItsWay={!failed}>
          {courier ? (
            <CourierStampedBubble
              side="person"
              time={{ at: sentAt, label: courierClockLabel(sentAt) }}
              faded={!failed}
              waiting={null}
            >
              {children}
            </CourierStampedBubble>
          ) : (
            children
          )}
        </UserMessageBubble>
      </div>
    </div>
  );
}

function PendingFollowUp({
  model,
  task,
  focused,
}: {
  readonly task: Conversation;
  readonly focused: boolean;
  readonly model: string;
}): ReactNode {
  const [pickerStore] = useState(createComposerPickerStore);
  const text = useStore(task.view, (state) => state?.input ?? "");
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (!(task instanceof OpeningConversation)) return;
    task.followUpInput(input.current, composing.current);
    return () => task.followUpInput(null, false);
  }, [task]);
  useLayoutEffect(() => {
    if (focused && !isMobileApp())
      input.current?.focus({ preventScroll: true });
  }, [focused]);
  return (
    <ComposerArea
      pickerStore={pickerStore}
      expansion={null}
      attachmentsStrip={null}
      overlay={null}
      utilityRail={null}
      editor={
        <Textarea
          variant="bare"
          size="composer"
          data-composer-editor=""
          className={PHONE_COMPOSER_EDITOR_CAP_CLASSNAME}
          ref={input}
          aria-label="Write a follow-up"
          placeholder="Ask anything…"
          rows={1}
          onCompositionStart={(event) => {
            composing.current = true;
            if (task instanceof OpeningConversation)
              task.followUpInput(event.currentTarget, true);
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            if (task instanceof OpeningConversation)
              task.followUpInput(event.currentTarget, false);
          }}
          value={text}
          onChange={(event) => task.type(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.shiftKey || isMobileApp() || !isPlainEnter(event)) return;
            event.preventDefault();
            event.stopPropagation();
            task.enqueue();
          }}
        />
      }
      toolbar={
        <div className="flex h-11.5 items-center justify-end gap-3 px-3">
          <span className="truncate text-ui-xs text-muted-foreground">
            {model}
          </span>
          <Button
            size="icon-sm"
            aria-label="Queue follow-up"
            disabled={!text.trim()}
            onClick={() => {
              task.enqueue();
              input.current?.focus();
            }}
          >
            <ArrowUp />
          </Button>
        </div>
      }
    />
  );
}
