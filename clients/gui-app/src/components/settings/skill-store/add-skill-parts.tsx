import { useEffect, useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

/** What Add skill was given, a file or a repository, and the way back to give something else. */
export function GivenLine(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly detail: ReactNode;
  readonly action: "Change" | "Replace";
  readonly disabled: boolean;
  readonly onAction: () => void;
}): ReactNode {
  const Icon = props.icon;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/3 py-1 ps-2.5 pe-1">
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-mono text-ui-xs">
        {props.label}
      </span>
      {props.detail}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="ms-auto shrink-0"
        disabled={props.disabled}
        onClick={props.onAction}
      >
        {props.action}
      </Button>
    </div>
  );
}

export function AddSkillFooter(props: {
  /** Why the last press added nothing; null until one fails. */
  readonly refusal: string | null;
  readonly label: string;
  readonly ready: boolean;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}): ReactNode {
  const { pending, refusal } = props;
  const submit = useRef<HTMLButtonElement>(null);
  // The button is off while its press is on the way, which takes the keyboard from it.
  useEffect(() => {
    if (refusal !== null && !pending) submit.current?.focus();
  }, [refusal, pending]);
  return (
    <>
      {refusal === null ? null : (
        <p
          role="alert"
          className="px-5 pb-4 text-ui-xs text-destructive wrap-anywhere"
        >
          {refusal}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="default-touch"
          disabled={pending}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          ref={submit}
          type="button"
          size="default-touch"
          disabled={!props.ready || pending}
          onClick={props.onSubmit}
        >
          {pending ? <FilledButtonSpinner /> : null}
          {props.label}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Waiting on a filled button, in its own colour: the muted spinner cannot be seen on it. */
export function FilledButtonSpinner(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId="pending-spinner"
      variant={undefined}
      tone="inherit"
    />
  );
}
