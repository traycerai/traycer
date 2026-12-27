import { useId, useState, type ReactNode } from "react";
import { EXAMPLE_PAIRS } from "@/components/migration-lesson/before-now-example";
import { NOTHING_LIT_OR_OPEN } from "@/components/migration-lesson/before-now-state";
import { BeforeNowView } from "@/components/migration-lesson/before-now-view";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  useSaveMigrationLessonTick,
  type MigrationLessonTick,
} from "@/hooks/epic/use-epic-migration-lesson-settings";
import { useOpenLink } from "@/lib/links/open-link";

const LEARN_MORE_URL = "https://docs.traycer.ai/panels/agents";

/**
 * What changed in old tasks, shown on an example. Only the box in its bottom
 * line can be changed.
 */
export function MigrationLessonExample(props: {
  readonly open: boolean;
  /** What is saved now. */
  readonly savedTick: MigrationLessonTick;
  /** What opened it: a press in WebKit does not focus a button by itself. */
  readonly returnFocusTo: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        returnFocusTo={props.returnFocusTo}
        className="flex h-184 flex-col sm:max-w-[min(66rem,calc(100%-2rem),var(--safe-area-width))]"
      >
        <DialogHeader>
          <DialogTitle size="lg">What changed in old tasks</DialogTitle>
          <DialogDescription>
            Chats an agent started inside another chat are workers now. All
            others are bots.
          </DialogDescription>
        </DialogHeader>
        <ExampleList />
        <BottomLine savedTick={props.savedTick} onClose={props.onClose} />
      </DialogContent>
    </Dialog>
  );
}

function ExampleList(): ReactNode {
  const [state, setState] = useState(NOTHING_LIT_OR_OPEN);
  return (
    <BeforeNowView
      pairs={EXAMPLE_PAIRS}
      state={state}
      onStateChange={setState}
      nowSlot="An example task"
    />
  );
}

function BottomLine(props: {
  readonly savedTick: MigrationLessonTick;
  readonly onClose: () => void;
}): ReactNode {
  const { savedTick, onClose } = props;
  // `null` until the person changes the box. Till then it shows what is saved.
  const [changedTo, setChangedTo] = useState<boolean | null>(null);
  const hide = changedTo ?? savedTick !== "off";
  const { save, isSavedTickInDoubt } = useSaveMigrationLessonTick();
  const openLink = useOpenLink();
  const boxId = useId();
  const done = (): void => {
    const tick = hide ? "on" : "off";
    if (tick === savedTick && !isSavedTickInDoubt()) {
      onClose();
      return;
    }
    save.mutate(tick, {
      onSuccess: (answer) => {
        if (answer.outcome === "answered") onClose();
      },
    });
  };
  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end">
      <div className="mr-auto flex flex-wrap items-center gap-x-4 gap-y-1 max-sm:basis-full">
        <Label htmlFor={boxId} variant="option">
          <Checkbox
            id={boxId}
            checked={hide}
            disabled={save.isPending}
            onCheckedChange={(checked) => {
              setChangedTo(checked === true);
            }}
          />
          Don't show for migrated tasks
        </Label>
        {save.isError || save.data?.outcome === "refused" ? (
          <p role="alert" className="text-destructive">
            Couldn't save. Try again.
          </p>
        ) : null}
      </div>
      <Button variant="ghost" asChild>
        <a
          href={LEARN_MORE_URL}
          onClick={(event) => {
            event.preventDefault();
            void openLink(LEARN_MORE_URL, "docs", null);
          }}
        >
          Learn more
        </a>
      </Button>
      <Button disabled={save.isPending} onClick={done}>
        {save.isPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Done
      </Button>
    </DialogFooter>
  );
}
