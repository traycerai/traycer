import { useEffect, useId, useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import type { SkillMode } from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { NewSkillAppliesTo } from "./applies-to-panel";
import { ChoiceSelect } from "./choice-select";
import type { SkillSettingOption } from "./skill-dialog-words";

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

/** What is picked for the skills, side by side over the whole width, and under each other where that is narrow. */
export function Fields(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="@container">
      <dl className="grid gap-3 text-ui-sm @md:auto-cols-fr @md:grid-flow-col">
        {props.children}
      </dl>
    </div>
  );
}

export function Field(props: {
  readonly label: string;
  /** The classes that take it away where it says nothing for now; null while it shows. */
  readonly hidden: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      aria-hidden={props.hidden !== null || undefined}
      className={cn("flex min-w-0 flex-col gap-1.5", props.hidden)}
    >
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="flex min-w-0">{props.children}</dd>
    </div>
  );
}

export function AppliesToField(props: {
  readonly label: "Who gets it" | "Who gets them";
  readonly environment: SkillsPickEnvironment;
  readonly appliesTo: AppliesTo;
  readonly disabled: boolean;
  readonly onApply: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const labelId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <dt id={labelId} className="text-muted-foreground">
        {props.label}
      </dt>
      <dd className="flex min-w-0">
        <NewSkillAppliesTo
          look="field"
          environment={props.environment}
          labelledBy={labelId}
          appliesTo={props.appliesTo}
          disabled={props.disabled}
          unavailable={null}
          onApply={props.onApply}
        />
      </dd>
    </div>
  );
}

/** The mode of skills that are made here or imported. */
export function ModeField(props: {
  readonly mode: SkillMode;
  readonly options: readonly SkillSettingOption<SkillMode>[];
  readonly disabled: boolean;
  readonly onMode: (mode: SkillMode) => void;
}): ReactNode {
  return (
    <Field label="Mode" hidden={null}>
      <ChoiceSelect
        look="field"
        label="Mode"
        value={props.mode}
        choices={props.options.map(({ setting, description, off }) => {
          const label = skillModeLabel(setting);
          return { value: setting, label, inText: label, description, off };
        })}
        locked={null}
        disabled={props.disabled}
        onPick={props.onMode}
      />
    </Field>
  );
}

/** Over the window's buttons: why the last press failed, or that nobody knows; null for nothing. */
export function RefusalLine(props: {
  readonly words: string | null;
}): ReactNode {
  return props.words === null ? null : (
    <p
      role="alert"
      className="px-5 pb-4 text-ui-xs text-destructive wrap-anywhere"
    >
      {props.words}
    </p>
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
  const cancel = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  // The button is off while its press is on the way, which takes the keyboard
  // from it. It stays off where the skill turns out to be there.
  useEffect(() => {
    if (refusal === null || pending) return;
    const isOff = submit.current?.disabled === true;
    (isOff ? cancel : submit).current?.focus();
  }, [refusal, pending]);
  return (
    <>
      <RefusalLine words={refusal} />
      <DialogFooter ref={keepNoticesAbove}>
        <Button
          ref={cancel}
          type="button"
          variant="ghost"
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
