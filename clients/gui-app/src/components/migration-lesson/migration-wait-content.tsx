import { useMemo, type ReactNode } from "react";
import {
  archivedChats,
  withoutArchivedWorkerCounts,
} from "@/components/migration-lesson/before-now-pairs";
import {
  BeforeNowWait,
  type ShownSide,
} from "@/components/migration-lesson/before-now-view";
import { MigrationFooter } from "@/components/migration-lesson/lesson-bottom-line";
import type { WaitList } from "@/components/migration-lesson/use-migration-lesson-window";
import { isSameChat } from "@/components/migration-lesson/lesson-chats";
import { waitPairs } from "@/components/migration-lesson/wait-pairs";
import {
  STEP_LABELS,
  type WaitProgress,
} from "@/components/migration-lesson/wait-progress";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useChatTitleSearchSupport } from "@/hooks/chats/use-chat-title-search";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

/** The big window of a migration before its lesson: the wait, or its failure. */
export function MigrationWaitContent(props: {
  readonly shown: ShownSide;
  readonly title: string;
  readonly description: string;
  readonly list: WaitList;
  /** What stands at the end of the heading of After. */
  readonly nowSlot: ReactNode;
  /**
   * What a screen reader is told as it changes. The window keeps the focus from
   * the wait to its failure, so the title and the description go unspoken then.
   */
  readonly spoken: string | null;
  /** What stands on the left of the bottom line. */
  readonly line: ReactNode;
  /** What stands on its right. */
  readonly children: ReactNode;
}): ReactNode {
  const { isWhole, view, onViewChange } = props.list;
  const chats = useStableItems(props.list.chats, isSameChat);
  const searchesTitles = useChatTitleSearchSupport(useMaybeOpenEpicHandle());
  const { pairs, archived } = useMemo(() => {
    const full = waitPairs(chats);
    const sides = searchesTitles ? withoutArchivedWorkerCounts(full) : full;
    return {
      pairs: sides,
      archived: searchesTitles
        ? { before: 0, now: 0 }
        : archivedChats(chats, sides),
    };
  }, [chats, searchesTitles]);
  return (
    <>
      <DialogHeader>
        <DialogTitle size="lg">{props.title}</DialogTitle>
        <DialogDescription>{props.description}</DialogDescription>
      </DialogHeader>
      <BeforeNowWait
        shown={props.shown}
        pairs={pairs}
        state={view}
        onStateChange={onViewChange}
        nowSlot={props.nowSlot}
        showsNumbers={isWhole}
        archived={archived}
        spoken={props.spoken}
      />
      <MigrationFooter>
        {props.line === null ? null : (
          <p className="mr-auto text-muted-foreground max-sm:basis-full">
            {props.line}
          </p>
        )}
        {props.children}
      </MigrationFooter>
    </>
  );
}

/** How far the migration is, in the place of the button that ends the lesson. */
export function MigrationProgress(props: {
  readonly name: string;
  readonly progress: WaitProgress;
}): ReactNode {
  const { step, percent } = props.progress;
  const isPhone = useIsMobileViewport();
  const label = STEP_LABELS[step];
  const filled = step === "finalize" ? 100 : (percent ?? 0);
  const count = percent === null ? null : `${String(percent)}%`;
  return (
    <div
      role="progressbar"
      aria-label={props.name}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={count === null ? label : `${label} ${count}`}
      className={cn(
        "relative flex h-8 w-44 max-w-full items-center justify-center gap-2 overflow-hidden rounded-md bg-foreground/5 px-3 font-medium ring-1 ring-border ring-inset",
        isPhone && "grow",
      )}
    >
      <span
        style={{ width: `${String(filled)}%` }}
        className="absolute inset-y-0 left-0 border-b-3 border-primary bg-foreground/8 transition-[width] duration-150 motion-reduce:transition-none"
      />
      <span className="relative">{label}</span>
      {count === null ? (
        <AgentSpinningDots
          className="relative"
          testId={undefined}
          variant="typing"
        />
      ) : (
        <span className="relative tabular-nums">{count}</span>
      )}
    </div>
  );
}
