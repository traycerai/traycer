import { pendingTasks } from "@/stores/home/pending-task";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef, useMemo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { useDraftFirstImageFetcher } from "@/lib/attachments/use-draft-image-fetcher";
import {
  composerClipboardProjection,
  unavailableAttachmentFileName,
} from "@/lib/composer/composer-display-plain-text";
import type { PendingTask, PendingTaskView } from "@/stores/home/pending-task";
import { isMobileApp } from "@/lib/mobile-app";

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
  const visible = task !== undefined;
  return (
    <>
      {visible ? <PendingTaskSurface task={task} focused={focused} /> : null}
      <div className={visible ? "hidden" : "contents"} inert={visible}>
        {children}
      </div>
    </>
  );
}

function PendingTaskSurface({
  task,
  focused,
}: {
  readonly task: PendingTask;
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
  readonly task: PendingTask;
  readonly view: Omit<PendingTaskView, "input">;
  readonly focused: boolean;
}): ReactNode {
  const fetcher = useDraftFirstImageFetcher(
    useLandingImageFetcher(),
    view.hostId,
  );
  const displayText = useMemo(
    () =>
      composerClipboardProjection(view.content, (node) =>
        node.type === "imageAttachment"
          ? ""
          : unavailableAttachmentFileName(node),
      ),
    [view.content],
  );
  const last = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (focused && view.queued.length > 0)
      last.current?.scrollIntoView({ block: "nearest" });
  }, [focused, view.queued]);
  return (
    <section
      aria-label="Task conversation"
      className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-4 px-6 pt-4 pb-safe-bottom-gutter max-md:px-4"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <div className="flex max-w-[90%] flex-col gap-2 self-end rounded-2xl bg-foreground/8 px-4 py-3">
          <AttachmentStrip
            content={view.content}
            onRemoveImage={null}
            fetcher={fetcher}
            sessionObjectUrl={sessionObjectUrl}
            uploading={view.uploading}
          />
          <p className="whitespace-pre-wrap wrap-anywhere">{displayText}</p>
        </div>
        {view.failed ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span role="alert" className="text-ui-sm text-destructive">
              {view.imageError ??
                view.deliveryError ??
                "Couldn’t confirm delivery."}
            </span>
            <Button variant="outline" size="sm" onClick={() => task.edit()}>
              Edit draft
            </Button>
            <Button size="sm" onClick={() => task.retry()}>
              {view.imageError === undefined ? "Retry" : "Retry upload"}
            </Button>
          </div>
        ) : (
          <span
            role="status"
            className="self-end text-ui-xs text-muted-foreground animate-in fade-in delay-300 motion-reduce:animate-none"
          >
            Sending…
          </span>
        )}
        {view.queued.map((message) => (
          <div
            key={message.messageId}
            className="flex max-w-[90%] flex-col gap-1 self-end rounded-2xl bg-foreground/8 px-4 py-3"
          >
            <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
            <span className="text-ui-xs text-muted-foreground">Queued</span>
          </div>
        ))}
        <div ref={last} />
      </div>
      <PendingFollowUp task={task} focused={focused} />
    </section>
  );
}

function PendingFollowUp({
  task,
  focused,
}: {
  readonly task: PendingTask;
  readonly focused: boolean;
}): ReactNode {
  const text = useStore(task.view, (state) => state?.input ?? "");
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (focused && !isMobileApp())
      input.current?.focus({ preventScroll: true });
  }, [focused]);
  return (
    <div className="flex items-end gap-2 rounded-xl border bg-card p-2 focus-within:border-ring">
      <Textarea
        variant="bare"
        ref={input}
        aria-label="Write a follow-up"
        placeholder="Write a follow-up…"
        value={text}
        onChange={(event) => task.type(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            isMobileApp()
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          task.enqueue();
        }}
      />
      <Button
        size="icon"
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
  );
}
