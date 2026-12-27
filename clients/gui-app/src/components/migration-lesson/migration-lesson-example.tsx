import { useState, type ReactNode } from "react";
import { EXAMPLE_PAIRS } from "@/components/migration-lesson/before-now-example";
import { NOTHING_LIT_OR_OPEN } from "@/components/migration-lesson/before-now-state";
import { BeforeNowView } from "@/components/migration-lesson/before-now-view";
import { LessonBottomLine } from "@/components/migration-lesson/lesson-bottom-line";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useSaveMigrationLessonTick,
  type MigrationLessonTick,
} from "@/hooks/epic/use-epic-migration-lesson-settings";

/**
 * What changed in old tasks, shown on an example. Only the box in its bottom
 * line can be changed.
 */
export function MigrationLessonExample(props: {
  readonly open: boolean;
  /** What is saved now. */
  readonly savedTick: MigrationLessonTick;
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
        className="flex h-184 flex-col sm:max-w-[min(66rem,calc(100%-2rem))]"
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
      showsNumbers
      archived={null}
      notKnownLine={null}
      nowRowEnd={null}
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
  const save = useSaveMigrationLessonTick();
  const done = (): void => {
    const tick = hide ? "on" : "off";
    if (tick === savedTick) {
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
    <LessonBottomLine
      boxLabel="Don't show for migrated tasks"
      checked={hide}
      onCheckedChange={setChangedTo}
      saving={save.isPending}
      failed={save.isError || save.data?.outcome === "refused"}
      buttonLabel="Done"
      onPress={done}
      onClose={null}
    />
  );
}
