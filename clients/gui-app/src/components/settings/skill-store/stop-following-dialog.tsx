import { useEffect, useRef, useState, type ReactNode } from "react";
import { LabelledControl } from "@/components/task-move/task-move-views";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { RadioGroup } from "@/components/ui/radio-group";
import { useSkillRepositoryStop } from "@/hooks/skill-store/use-skill-settings-mutations";
import { focusDialogItself } from "@/lib/focus-dialog-itself";
import type { SkillRepository } from "@/lib/skill-store/skill-store-answers";
import type { SkillsOfStopped } from "@/lib/skill-store/skill-store-call";
import { useFocusAfterClose } from "./use-focus-after-close";

export function StopFollowingDialog(props: {
  readonly environmentId: string;
  readonly repository: SkillRepository;
  /** What tells it apart from the environment's other repositories. */
  readonly name: string;
  /** New skills are raised there as pull requests, which ends with it. */
  readonly takesNewSkills: boolean;
  /** The row's menu button, which has the keyboard again once this closes, unless its row went. */
  readonly openedBy: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { repository, name, onClose } = props;
  const skillsHere = repository.skills.length;
  const focusAfterClose = useFocusAfterClose(props.openedBy, null);
  const [then, setThen] = useState<SkillsOfStopped>("keep");
  const stop = useSkillRepositoryStop(props.environmentId, {
    sourceId: repository.sourceId,
    name,
  });
  const button = useRef<HTMLButtonElement>(null);
  // The button is off while its press is on the way, which takes the keyboard from it.
  useEffect(() => {
    if (stop.isError) button.current?.focus();
  }, [stop.isError]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !stop.isPending) onClose();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,48rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
        onOpenAutoFocus={focusDialogItself}
        closeDisabled={stop.isPending}
        onCloseAutoFocus={focusAfterClose}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Stop following {name}?
          </DialogTitle>
          <DialogDescription>
            {skillsComeFromIt(skillsHere)}
            {props.takesNewSkills
              ? " New skills from agents start as Supervised again."
              : ""}
          </DialogDescription>
        </DialogHeader>
        {skillsHere === 0 ? null : (
          <div className="flex min-h-0 flex-col overflow-y-auto px-5 py-4">
            <div className="rounded-md border p-3">
              <RadioGroup
                aria-label="Its skills"
                value={then}
                disabled={stop.isPending}
                onValueChange={(value) => {
                  if (value === "keep" || value === "delete") setThen(value);
                }}
              >
                <LabelledControl
                  label="Keep a copy in Traycer"
                  sub="The same agents get them. Changes wait for approval."
                  testId={undefined}
                  control={{
                    kind: "radio",
                    value: "keep",
                    disabled: stop.isPending,
                  }}
                />
                <LabelledControl
                  label="Delete its skills"
                  sub="You can restore them from History."
                  testId={undefined}
                  control={{
                    kind: "radio",
                    value: "delete",
                    disabled: stop.isPending,
                  }}
                />
              </RadioGroup>
            </div>
          </div>
        )}
        <DialogFooter ref={keepNoticesAbove}>
          <Button
            type="button"
            variant="ghost"
            disabled={stop.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            ref={button}
            type="button"
            variant={then === "delete" ? "destructive" : "default"}
            disabled={stop.isPending}
            onClick={() => stop.mutate(then, { onSuccess: onClose })}
          >
            {stop.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Stop following
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function skillsComeFromIt(count: number): string {
  if (count === 0) return "It has no skills here.";
  return count === 1
    ? "1 skill here comes from it."
    : `${String(count)} skills here come from it.`;
}
