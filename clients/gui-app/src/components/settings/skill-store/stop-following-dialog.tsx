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
import {
  useSkillRepositoryStop,
  type StopFollowing,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import {
  skillName,
  type ListedSkill,
  type SkillMode,
  type SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { focusOpenTab } from "./focus-open-tab";
import { skillModeOptions } from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";

/** Asks what becomes of a followed repository's skills before it is no longer followed. */
export function StopFollowingDialog(props: {
  readonly environment: SkillsPickEnvironment;
  readonly repository: SkillRepository;
  /** What tells it apart from the environment's other repositories. */
  readonly name: string;
  /** New skills are raised there as pull requests, which ends with it. */
  readonly takesNewSkills: boolean;
  /** Its skills as the environment has them. */
  readonly skills: readonly ListedSkill[];
  /** The row's menu button, which has the keyboard again once this closes, unless its row went. */
  readonly openedBy: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { environment, repository, name, openedBy, onClose } = props;
  const skillsHere = repository.skills.length;
  const [page] = useState(() => openedBy?.closest("[data-slot=tabs]") ?? null);
  const [then, setThen] = useState<StopFollowing["skills"]>("keep");
  const [mode, setMode] = useState<SkillMode>("supervised");
  const stop = useSkillRepositoryStop(environment.environmentId, {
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
                  if (value === "keep" || value === "remove") setThen(value);
                }}
              >
                <LabelledControl
                  label="Keep a copy in Traycer"
                  sub="The same agents get them. Updates from GitHub stop."
                  testId={undefined}
                  control={{
                    kind: "radio",
                    value: "keep",
                    disabled: stop.isPending,
                  }}
                />
                {then === "keep" ? (
                  <KeptOnMode
                    mode={mode}
                    personal={environment.personal}
                    frozen={props.skills.filter(isFrozen).length}
                    disabled={stop.isPending}
                    onMode={setMode}
                  />
                ) : null}
                <LabelledControl
                  label="Delete its skills"
                  sub="You can restore them from History."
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
            variant={then === "remove" ? "destructive" : "default"}
            disabled={stop.isPending}
            onClick={() =>
              stop.mutate(
                then === "remove"
                  ? { skills: then }
                  : { skills: then, modes: keptOn(props.skills, mode) },
                { onSuccess: onClose },
              )
            }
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

/** The mode the kept skills go on with. */
function KeptOnMode(props: {
  readonly mode: SkillMode;
  readonly personal: boolean;
  /** How many of them are Frozen now. */
  readonly frozen: number;
  readonly disabled: boolean;
  readonly onMode: (mode: SkillMode) => void;
}): ReactNode {
  const { mode, frozen } = props;
  return (
    <div className="ms-6.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-ui-sm">
      <span className="text-muted-foreground">Mode from now on</span>
      <SkillModeSelect
        look="boxed"
        value={mode}
        options={skillModeOptions(null, props.personal)}
        disabled={props.disabled}
        memberReadOnly={false}
        pending={false}
        paused={null}
        ariaLabel="Mode from now on"
        onChange={props.onMode}
      />
      {frozen === 0 || mode === "frozen" ? null : (
        <p className="basis-full text-ui-xs text-muted-foreground">
          {frozen === 1
            ? "The Frozen one stays Frozen."
            : `The ${String(frozen)} Frozen ones stay Frozen.`}
        </p>
      )}
    </div>
  );
}

function isFrozen({ mode }: ListedSkill): boolean {
  return mode === "frozen";
}

/** The skills that go on with another mode than Supervised: those Frozen now stay so. */
function keptOn(
  skills: readonly ListedSkill[],
  picked: SkillMode,
): Extract<StopFollowing, { readonly skills: "keep" }>["modes"] {
  return skills.flatMap((skill) => {
    const mode = isFrozen(skill) ? "frozen" : picked;
    return mode === "frozen" || mode === "self_evolving"
      ? [{ skillId: skill.skillId, name: skillName(skill), mode }]
      : [];
  });
}

function skillsComeFromIt(count: number): string {
  if (count === 0) return "It has no skills here.";
  return count === 1
    ? "1 skill here comes from it."
    : `${String(count)} skills here come from it.`;
}
