import { useState, type ReactNode } from "react";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { MoreHorizontal, XIcon } from "lucide-react";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  useSkillFreeze,
  useSkillRemove,
  useSkillRestore,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
  type SkillWriteResult,
} from "@/hooks/skill-store/use-skill-store-writes";
import type {
  ListedSkill,
  SkillVersion,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  FROZEN_LOCK_TOOLTIP,
  WAITING_FOR_AN_ADMIN,
  authorName,
} from "@/lib/skill-store/skill-store-words";
import { InfoTip } from "./info-tip";
import {
  FROZEN_SWITCH_TOOLTIP,
  removeDescription,
  removeTitle,
  waitingLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { SkillHistoryTab } from "./skill-history-tab";
import { SkillHeaderPlaceChip } from "./skill-widen-menu";

/**
 * An ordinary skill's place chip is the first tab stop. Focusing it on open
 * would open its tooltip, which would take the Escape that closes the dialog.
 * Focus stays on the panel; Tab still reaches the chip.
 * A touch search, were it ever first, keeps the shared decline.
 */
function focusPanelRatherThanPlaceChip(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.focus();
  }
}

/**
 * The open skill's files and History. The reviewer can freeze it. A person
 * can remove it or use its offered widening when no visible change waits.
 */
export function SkillDialog(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  // The oldest waiting change: its review also names the others it settles.
  const waiting = props.skill.waiting.at(0);
  // The copy in use, read once while the skill is open: the Skill tab shows
  // its files and the place chip its wider places, and switching tabs does
  // not read it again.
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.skill.inUse.version,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
        onOpenAutoFocus={focusPanelRatherThanPlaceChip}
      >
        <SkillHeader
          environmentId={props.environmentId}
          skill={props.skill}
          version={version}
          onClose={props.onClose}
        />
        {waiting === undefined ? null : (
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 py-1.5 ps-4 pe-3">
            <p className="min-w-0 flex-1 wrap-anywhere">
              {waiting.by.traycer
                ? "Traycer has an update."
                : waitingLine(authorName(waiting.by), waiting.gone)}
            </p>
            {props.skill.reviewer ? (
              <Button
                type="button"
                size="sm"
                onClick={() => props.onReview(waiting)}
              >
                Review
              </Button>
            ) : (
              <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 text-ui-xs text-muted-foreground wrap-anywhere">
                  {WAITING_FOR_AN_ADMIN}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  onClick={() => props.onReview(waiting)}
                >
                  View
                </Button>
              </span>
            )}
          </div>
        )}
        <Tabs defaultValue="skill" className="min-h-0 flex-1 gap-0">
          <div className="shrink-0 px-4 pt-2">
            <TabsList variant="line" className="w-full justify-start">
              <TabsTrigger value="skill" className="flex-none">
                Skill
              </TabsTrigger>
              <TabsTrigger value="history" className="flex-none">
                History
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="skill" className="flex min-h-0 flex-col">
            <SkillFilesTab
              environmentId={props.environmentId}
              skillId={props.skill.skillId}
              version={version}
            />
          </TabsContent>
          <TabsContent value="history" className="flex min-h-0 flex-col">
            <SkillHistoryTab
              environmentId={props.environmentId}
              skill={props.skill}
            />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function SkillHeader(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly version: UseQueryResult<SkillVersion>;
  readonly onClose: () => void;
}): ReactNode {
  // The menu holds only Remove, so it is not drawn while Remove is not offered.
  const changeable = changeableSkill(props.skill);
  // The list read can hide Remove before the write finishes. Keep the
  // mutation observer with the open detail so its close callback still runs.
  const remove = useSkillRemove(props.environmentId, {
    skillId: props.skill.skillId,
    name: props.skill.inUse.name,
  });
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
        <DialogTitle className="max-w-full min-w-0 truncate">
          {props.skill.inUse.name}
        </DialogTitle>
        {!props.skill.reviewer && props.skill.frozen ? (
          <InfoTip label={FROZEN_LOCK_TOOLTIP} mark="lock" side="top" />
        ) : null}
        {props.skill.builtIn === null ? (
          <div className="max-w-full min-w-0">
            <SkillHeaderPlaceChip
              environmentId={props.environmentId}
              skill={props.skill}
              version={props.version}
            />
          </div>
        ) : (
          <TooltipWrapper
            label="No longer updates with the app. Traycer's updates need approval."
            side="top"
            sideOffset={undefined}
            align="center"
          >
            <span>Changed</span>
          </TooltipWrapper>
        )}
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {props.skill.reviewer ? (
          <FrozenSwitch
            environmentId={props.environmentId}
            skill={props.skill}
          />
        ) : null}
        {changeable === null ? null : (
          <RemoveMenu
            skill={changeable}
            description={removeDescription(props.skill)}
            remove={remove}
            onRemoved={props.onClose}
            resetVersion={
              props.skill.reviewer
                ? (props.skill.builtIn?.settled ?? null)
                : null
            }
            environmentId={props.environmentId}
            confirmRemoval={
              props.skill.builtIn === null || props.skill.reviewer
            }
          />
        )}
        <DialogClose asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="Close"
          >
            <XIcon />
          </Button>
        </DialogClose>
      </div>
    </div>
  );
}

/**
 * The switch shows what the server holds: it moves when the list is read
 * again after the write, and stays where it was when the write fails.
 */
function FrozenSwitch(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
}): ReactNode {
  const freeze = useSkillFreeze(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  return (
    <>
      <label className="flex items-center gap-2 font-medium">
        <Switch
          checked={props.skill.frozen}
          disabled={writing}
          onCheckedChange={(frozen) => freeze.mutate(frozen)}
        />
        Frozen
        {freeze.isPending ? <MutedAgentSpinner /> : null}
      </label>
      <InfoTip label={FROZEN_SWITCH_TOOLTIP} mark="info" side="top" />
    </>
  );
}

function RemoveMenu(props: {
  readonly skill: ChangeableSkill;
  readonly description: string;
  readonly remove: UseMutationResult<SkillWriteResult, Error, string>;
  readonly onRemoved: () => void;
  readonly resetVersion: string | null;
  readonly environmentId: string;
  readonly confirmRemoval: boolean;
}): ReactNode {
  // The base the question was asked on, held while it is open: a reread can
  // move the list's base, and the confirmation must not remove a version it
  // did not show. The store answers that base as stale instead.
  const [askedBase, setAskedBase] = useState<string | null>(null);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const [resetting, setResetting] = useState(false);
  const showReset = resetting && props.resetVersion !== null;
  const restore = useSkillRestore(props.environmentId, props.skill);
  if (resetting && !showReset) setResetting(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="More"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {props.resetVersion === null ? null : (
            <DropdownMenuItem
              disabled={writing}
              onSelect={() => setResetting(true)}
            >
              Reset
            </DropdownMenuItem>
          )}
          {/* The item, not the trigger, is off while a write on the skill
              is on its way: a disabled trigger cannot take back the focus
              the question returns, and the dialog would lose it. */}
          <DropdownMenuItem
            variant="destructive"
            disabled={writing}
            onSelect={() => {
              if (props.confirmRemoval) setAskedBase(props.skill.base);
              else
                props.remove.mutate(props.skill.base, {
                  onSuccess: (result) => {
                    if (result.kind === "written") props.onRemoved();
                  },
                });
            }}
          >
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDestructiveDialog
        open={showReset}
        onOpenChange={setResetting}
        title={`Reset ${props.skill.name}?`}
        description="It follows Traycer again. Your changes stay in History."
        cascadeSummary={null}
        actionLabel="Reset"
        isPending={restore.isPending}
        blockedReason={null}
        onConfirm={() => {
          if (props.resetVersion === null) return;
          restore.mutate(
            { base: props.skill.base, version: props.resetVersion },
            { onSuccess: () => setResetting(false) },
          );
        }}
      />
      <ConfirmDestructiveDialog
        open={askedBase !== null}
        onOpenChange={(open) => {
          if (!open) setAskedBase(null);
        }}
        title={removeTitle(props.skill.name)}
        description={props.description}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={props.remove.isPending}
        blockedReason={null}
        onConfirm={() => {
          if (askedBase === null) return;
          props.remove.mutate(askedBase, {
            // Written, the skill closes: removed here, it leaves the list and
            // the page lets it go; sent for approval, its line is in the
            // strip. Too late, only the question closes.
            onSuccess: (result) => {
              if (result.kind === "written") props.onRemoved();
              else setAskedBase(null);
            },
          });
        }}
      />
    </>
  );
}
