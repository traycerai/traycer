import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { openNewFactory } from "./open-new-factory";
import type { TaskListCategory } from "./task-list-grouping";

/**
 * What a group with no rows shows under its heading, in place of them: what
 * goes there, and one link on from it. The + beside the heading starts one.
 * Its link follows the heading's controls in the tab order.
 */
export function TaskListEmptyCard(props: {
  readonly kind: TaskListCategory["kind"];
  readonly onExplainFactories: () => void;
}): ReactNode {
  if (props.kind === "task") return <EmptyTasksCard />;
  return <EmptyFactoriesCard onExplain={props.onExplainFactories} />;
}

/** An empty Factories group's card: what a factory is, and the way to the explainer. */
function EmptyFactoriesCard(props: {
  readonly onExplain: () => void;
}): ReactNode {
  return (
    <EmptyGroupCard
      lead="No factories yet."
      text="A factory is a task whose bots keep doing a job on their own."
    >
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={props.onExplain}
      >
        What is a factory?
      </Button>
    </EmptyGroupCard>
  );
}

/** An empty Tasks group's card: where a closed task is found again. */
function EmptyTasksCard(): ReactNode {
  const { openHistory } = useSystemTabModalActions();
  return (
    <EmptyGroupCard
      lead="No tasks open."
      text="Start one, or reopen one from History."
    >
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        aria-haspopup="dialog"
        onClick={() => {
          openHistory();
        }}
      >
        Open History
      </Button>
    </EmptyGroupCard>
  );
}

/** The sentence, then its link on the next line, on the sentence's own start edge. */
function EmptyGroupCard(props: {
  readonly lead: string;
  readonly text: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="mx-1.5 mt-0.5 mb-2.5 flex flex-col items-start gap-1 rounded-lg border border-border px-3 py-2.5 text-ui-xs text-muted-foreground">
      <p>
        <span className="font-semibold text-foreground">{props.lead}</span>{" "}
        {props.text}
      </p>
      {props.children}
    </div>
  );
}

/**
 * What a factory is, for someone who has not made one. Its "New factory"
 * closes it and starts one, leaving the focus to the new draft.
 */
export function FactoryExplainerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const startingFactory = useRef(false);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!startingFactory.current) return;
          startingFactory.current = false;
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>What is a factory?</DialogTitle>
          <DialogDescription>
            A factory is a task that keeps going. Its bots do the same job again
            and again without you starting them each time.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex list-disc flex-col gap-1.5 ps-5 text-ui-sm text-muted-foreground">
          <ExplainerPoint lead="One bot to talk to.">
            Each factory has a contact bot. Message it to change what the
            factory does.
          </ExplainerPoint>
          <ExplainerPoint lead="It tells you when it needs you.">
            A factory that is waiting on you shows a mark here and in
            notifications.
          </ExplainerPoint>
          <ExplainerPoint lead="Start from scratch or from a task.">
            Use + beside Factories, or turn a task you already have into one
            from its menu.
          </ExplainerPoint>
        </ul>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Close
            </Button>
          </DialogClose>
          <Button
            type="button"
            onClick={() => {
              startingFactory.current = true;
              props.onOpenChange(false);
              openNewFactory();
            }}
          >
            New factory
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExplainerPoint(props: {
  readonly lead: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li>
      <span className="font-semibold text-foreground">{props.lead}</span>{" "}
      {props.children}
    </li>
  );
}
