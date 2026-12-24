import { useState, type ReactNode } from "react";
import {
  LabelledControl,
  TaskMoveDialogContent,
} from "@/components/task-move/task-move-views";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup } from "@/components/ui/radio-group";
import { useSkillRepositoryStop } from "@/hooks/skill-store/use-skill-settings-mutations";
import type { SkillRepository } from "@/lib/skill-store/skill-store-answers";
import type { SkillsOfStopped } from "@/lib/skill-store/skill-store-call";
import { focusOpenTab } from "./focus-open-tab";

/** Asks what becomes of a followed repository's skills before it is no longer followed. */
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
  const { repository, name, openedBy, onClose } = props;
  const skillsHere = repository.skills.length;
  const [page] = useState(() => openedBy?.closest("[data-slot=tabs]") ?? null);
  const [skills, setSkills] = useState<SkillsOfStopped>("keep");
  const stop = useSkillRepositoryStop(props.environmentId, {
    sourceId: repository.sourceId,
    name,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !stop.isPending) onClose();
      }}
    >
      <TaskMoveDialogContent
        closeDisabled={stop.isPending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (openedBy?.isConnected) openedBy.focus();
          else focusOpenTab(page);
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Stop following {name}?
          </DialogTitle>
          <DialogDescription>
            {skillsComeFromIt(skillsHere)}
            {props.takesNewSkills
              ? " New skills are made in Traycer again and wait for approval."
              : ""}
          </DialogDescription>
        </DialogHeader>
        {skillsHere === 0 ? null : (
          <div className="flex min-h-0 flex-col overflow-y-auto px-5 py-4">
            <div className="rounded-md border p-3">
              <RadioGroup
                aria-label="Its skills"
                value={skills}
                disabled={stop.isPending}
                onValueChange={(value) => {
                  if (value === "keep" || value === "remove") setSkills(value);
                }}
              >
                <LabelledControl
                  label="Keep its skills"
                  sub={`They stay as skills made here, on Supervised. No more updates from ${name}.`}
                  testId={undefined}
                  control={{
                    kind: "radio",
                    value: "keep",
                    disabled: stop.isPending,
                  }}
                />
                <LabelledControl
                  label="Remove its skills"
                  sub="They go to Deleted. You can restore them there."
                  testId={undefined}
                  control={{
                    kind: "radio",
                    value: "remove",
                    disabled: stop.isPending,
                  }}
                />
              </RadioGroup>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={stop.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={skills === "remove" ? "destructive" : "default"}
            disabled={stop.isPending}
            onClick={() => stop.mutate(skills, { onSuccess: onClose })}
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
      </TaskMoveDialogContent>
    </Dialog>
  );
}

function skillsComeFromIt(count: number): string {
  if (count === 0) return "It has no skills here.";
  return count === 1
    ? "1 skill here comes from it."
    : `${String(count)} skills here come from it.`;
}
