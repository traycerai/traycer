import { useState, type ReactNode } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  countOf,
  type SkillBulkChange,
  type SkillBulkWrite,
} from "@/hooks/skill-store/use-skill-bulk-change";
import { useSkillRepositoriesOf } from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  useSkillAnyWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  changeWaits,
  skillIsFollowed,
  skillSettingOf,
  type SkillRepository,
  type SkillSetting,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import {
  skillModeLabel,
  whereShown,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  UNAVAILABLE_WHILE_WAITING,
  deletionAsksAdmin,
  deletionQuestionOf,
  turnOffQuestion,
} from "./skill-dialog-words";
import type { ListRow } from "./skill-list-model";
import { setModeQuestion, settingOptions } from "./skill-setting-options";
import { SetModeQuestionDialog } from "./skill-setting-picker";
import { SETTINGS_IN_ORDER } from "./skill-table-model";
import { unavailableAria } from "./unavailable-aria";
import { useFocusFromBar } from "./use-focus-from-bar";

/**
 * What can be done with the ticked skills. An action for only some of them
 * says how many it takes, and leaves the others as they are.
 */
export function SkillSelectionActions(props: {
  /** The page's, whose list the skills are in. */
  readonly environment: SkillsPickEnvironment;
  /** Whose list it is; null for the whole one. */
  readonly bot: BotPlace | null;
  readonly chosen: readonly ListRow[];
  /** The table's own, so its answer is taken also when a search has put these buttons away. */
  readonly change: SkillBulkWrite;
  /** Once any are changed: those that were ticked for it, but for the ones the store did not take, to try again. */
  readonly onChanged: (done: readonly ListRow[]) => void;
}): ReactNode {
  const { environment, chosen, change } = props;
  const { environmentId } = environment;
  const skills = chosen.flatMap(({ skill }) => (skill === null ? [] : [skill]));
  const repositories = useSkillRepositoriesOf([
    ...new Set(
      skills.flatMap((skill) =>
        skill.reviewer && skillIsFollowed(skill)
          ? [skill.owner.environmentId ?? environmentId]
          : [],
      ),
    ),
  ]);
  const busy = useSkillAnyWriteOnItsWay();
  // As they were when Delete was pressed: one edited since is not deleted unseen.
  const [asksToDelete, setAsksToDelete] = useState<
    readonly SkillWithCopy[] | null
  >(null);
  const [asksToTurnOff, setAsksToTurnOff] = useState(false);
  const deletable = skills.filter(canBeDeleted);
  const { opener: turnOffButton, onCloseAutoFocus: afterTurnOff } =
    useFocusFromBar();
  const { opener: deleteButton, onCloseAutoFocus: afterDelete } =
    useFocusFromBar();
  const send = (sent: SkillBulkChange, onAnswer: () => void) => {
    change.mutate(sent, {
      onSuccess: ({ done }) => {
        onAnswer();
        if (done.length === 0) return;
        const undone = new Set(askedOf(sent));
        for (const id of done) undone.delete(id);
        props.onChanged(chosen.filter((row) => !undone.has(idOf(row))));
      },
    });
  };
  // The pressed one stays until it is through, though the list turns first: it has the keyboard.
  const turning =
    change.isPending && change.variables.kind === "turn"
      ? change.variables
      : null;
  const turnable = (on: boolean) =>
    chosen.filter((row) => (row.off === null) !== on && canBeTurned(row));
  const turn = (on: boolean) => {
    const rows = turnable(on);
    send(
      {
        kind: "turn",
        on,
        skillIds: rows.flatMap(({ skill }) =>
          skill === null ? [] : [skill.skillId],
        ),
        traycers: rows.flatMap(({ skill, name }) =>
          skill === null ? [name] : [],
        ),
      },
      () => setAsksToTurnOff(false),
    );
  };
  const question = turnOffQuestion(environment, props.bot, turnable(false));
  const ofChosen = (count: number) =>
    count === chosen.length ? "" : ` ${String(count)}`;
  const noBin =
    deletable.length > 0 ? null : whyNoneCanBeDeleted(chosen, skills);
  return (
    <>
      {change.isPending ? <MutedAgentSpinner /> : null}
      <SetModeMenu
        skills={skills}
        chosen={chosen.length}
        repositories={repositories}
        busy={busy}
        pending={change.isPending}
        onSet={(setting, skillIds, onAnswer) =>
          send({ kind: "set_mode", setting, skillIds }, onAnswer)
        }
      />
      {[true, false].map((on) => {
        const pressed = turning?.on === on ? countOf(turning) : 0;
        const count = turning === null ? turnable(on).length : pressed;
        return count === 0 ? null : (
          <Button
            key={String(on)}
            ref={on ? undefined : turnOffButton}
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={busy || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (busy) return;
              if (on || question === null) turn(on);
              else setAsksToTurnOff(true);
            }}
          >
            {`Turn ${on ? "on" : "off"}${ofChosen(count)}`}
          </Button>
        );
      })}
      <TooltipWrapper
        label={noBin}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <Button
          ref={deleteButton}
          type="button"
          variant="destructive"
          size="sm"
          aria-disabled={busy || undefined}
          {...unavailableAria(noBin)}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={() => {
            if (noBin === null && !busy) setAsksToDelete(deletable);
          }}
        >
          <Trash2 aria-hidden />
          {`Delete${noBin === null ? ofChosen(deletable.length) : ""}`}
        </Button>
      </TooltipWrapper>
      {asksToTurnOff && question !== null ? (
        <ConfirmDestructiveDialog
          open
          onOpenChange={setAsksToTurnOff}
          onCloseAutoFocus={afterTurnOff}
          title={question.title}
          description={question.description}
          cascadeSummary={null}
          actionLabel="Turn off"
          actionVariant="default"
          isPending={change.isPending}
          blockedReason={null}
          onConfirm={() => turn(false)}
        />
      ) : null}
      {asksToDelete === null ? null : (
        <ConfirmDestructiveDialog
          open
          onOpenChange={(open) => {
            if (!open) setAsksToDelete(null);
          }}
          {...deletionQuestionOf(environment, props.bot, asksToDelete)}
          onCloseAutoFocus={afterDelete}
          cascadeSummary={null}
          isPending={change.isPending}
          blockedReason={null}
          onConfirm={() =>
            send(
              {
                kind: "delete",
                where: whereShown(environment),
                asksAdmin: deletionAsksAdmin(asksToDelete),
                skills: asksToDelete.flatMap((skill) => {
                  const changeable = changeableSkill(skill);
                  return changeable === null ? [] : [changeable];
                }),
              },
              () => setAsksToDelete(null),
            )
          }
        />
      )}
    </>
  );
}

/** The modes any of `skills` can be set to. One that does more than say who decides asks first. */
function SetModeMenu(props: {
  readonly skills: readonly SkillWithCopy[];
  /** How many rows are ticked, Traycer's skills too, which have no mode. */
  readonly chosen: number;
  readonly repositories: readonly SkillRepository[];
  readonly busy: boolean;
  readonly pending: boolean;
  /** `onAnswer` runs once the store has answered. */
  readonly onSet: (
    setting: SkillSetting,
    skillIds: readonly string[],
    onAnswer: () => void,
  ) => void;
}): ReactNode {
  const { skills, chosen, repositories, busy } = props;
  const [opened, setOpened] = useState(false);
  const [asking, setAsking] = useState<SkillSetting | null>(null);
  const { opener, onCloseAutoFocus } = useFocusFromBar();
  const open = opened && !busy;
  const settable = (setting: SkillSetting) =>
    skills.filter((skill) => canBeSetTo(skill, setting, repositories));
  // Those that have it already are not changed, and not counted as changed.
  const toSet = (setting: SkillSetting) =>
    settable(setting).filter((skill) => skillSettingOf(skill) !== setting);
  const settings = SETTINGS_IN_ORDER.map((setting) => ({
    setting,
    count: settable(setting).length,
  })).filter(({ count }) => count > 0);
  const question =
    asking === null ? null : setModeQuestion(asking, toSet(asking));
  if (asking !== null && question === null) setAsking(null);
  const set = (setting: SkillSetting) =>
    props.onSet(
      setting,
      toSet(setting).map(({ skillId }) => skillId),
      () => setAsking(null),
    );
  if (settings.length === 0) return null;
  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(opens) => setOpened(opens && !busy)}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="sm"
            // Not `disabled`, which would drop the keyboard while the press is on its way.
            aria-disabled={busy || undefined}
            className="aria-disabled:opacity-50"
          >
            Set mode
            <ChevronDown
              aria-hidden
              data-icon="inline-end"
              className="text-muted-foreground"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={keepNoticesAbove}
          align="end"
          className="w-max"
          // The bar can go with the last tick while the menu is still closing.
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {settings.map(({ setting, count }) => (
            <DropdownMenuItem
              key={setting}
              disabled={toSet(setting).length === 0}
              onSelect={() => {
                if (setModeQuestion(setting, toSet(setting)) === null)
                  set(setting);
                else setAsking(setting);
              }}
            >
              {skillModeLabel(setting)}
              {count === chosen ? null : (
                <span className="ms-auto ps-4 text-ui-xs text-muted-foreground">
                  {count} of {chosen}
                </span>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {asking === null || question === null ? null : (
        <SetModeQuestionDialog
          {...question}
          disabled={busy}
          pending={props.pending}
          onCloseAutoFocus={onCloseAutoFocus}
          onCancel={() => setAsking(null)}
          onConfirm={() => set(asking)}
        />
      )}
    </>
  );
}

/** As a change names it: Traycer's skills have names and no ids. */
function idOf({ skill, name }: ListRow): string {
  return skill === null ? name : skill.skillId;
}

function askedOf(change: SkillBulkChange): readonly string[] {
  switch (change.kind) {
    case "set_mode":
      return change.skillIds;
    case "delete":
    case "restore":
      return change.skills.map(({ skillId }) => skillId);
    case "turn":
      return [...change.skillIds, ...change.traycers];
  }
}

function canBeSetTo(
  skill: SkillWithCopy,
  setting: SkillSetting,
  repositories: readonly SkillRepository[],
): boolean {
  return (
    skill.reviewer &&
    settingOptions(skill, repositories, () => undefined).some(
      (option) => option.setting === setting && !option.off,
    )
  );
}

/** Traycer's by whoever can tick them. */
function canBeTurned({ skill }: ListRow): boolean {
  return skill === null || skill.inUse.mayTurn;
}

function canBeDeleted(skill: SkillWithCopy): boolean {
  return (
    changeableSkill(skill) !== null &&
    !skillIsFollowed(skill) &&
    !changeWaits(skill)
  );
}

function whyNoneCanBeDeleted(
  chosen: readonly ListRow[],
  skills: readonly SkillWithCopy[],
): string {
  if (skills.length === 0)
    return "Traycer's skills can be turned off, not deleted.";
  if (skills.every(skillIsFollowed) && skills.length === chosen.length)
    return "Delete them in their repository, or stop following it.";
  return skills.some(changeWaits)
    ? UNAVAILABLE_WHILE_WAITING
    : "None of these can be deleted.";
}
