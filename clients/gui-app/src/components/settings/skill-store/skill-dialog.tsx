import { useState, type ReactNode } from "react";
import { MoreHorizontal, XIcon } from "lucide-react";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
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
import {
  changeableSkill,
  useSkillFreeze,
  useSkillRemove,
  useSkillRestore,
  useSkillWriteOnItsWay,
  type SkillRestore,
} from "@/hooks/skill-store/use-skill-store-writes";
import type {
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  FROZEN_LOCK_TOOLTIP,
  WAITING_FOR_AN_ADMIN,
  authorName,
  sayChangedWhileLooking,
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
import type { SkillListsStatus } from "./skill-list-model";
import { SkillHeaderPlaceChip } from "./skill-widen-menu";

function focusPanelRatherThanPlaceChip(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/** One in-use copy over the list. */
export function SkillDialog(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly storeStatus: SkillListsStatus;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { skill } = props;
  const changeable = changeableSkill(skill);
  const canChange = skill.builtIn === null || props.storeStatus === "ready";
  const version = useSkillVersionQuery(
    props.environmentId,
    skill.skillId,
    skill.inUse.version,
  );
  const target = changeable ?? {
    skillId: skill.skillId,
    name: skill.inUse.name,
    base: skill.shared ?? skill.inUse.version,
  };
  const freeze = useSkillFreeze(props.environmentId, skill);
  const remove = useSkillRemove(
    props.environmentId,
    target,
    skill.builtIn === null
      ? null
      : (outcome) => {
          if (outcome === "live") props.onRemoved();
          else props.onClose();
        },
  );
  const restore = useSkillRestore(
    props.environmentId,
    target,
    skill.builtIn !== null ? props.onClose : null,
  );
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const resetVersion =
    changeable !== null && skill.reviewer
      ? (skill.builtIn?.settled ?? null)
      : null;
  const reset: ResetChoice | null =
    resetVersion === null
      ? null
      : {
          shown: { base: target.base, version: resetVersion },
          onConfirm: (confirmed, done) => {
            if (
              confirmed.base !== target.base ||
              confirmed.version !== resetVersion
            ) {
              sayChangedWhileLooking();
              done();
              return;
            }
            restore.mutate(confirmed, { onSuccess: done });
          },
        };
  const status =
    skill.builtIn === null ? (
      <div className="max-w-full min-w-0">
        <SkillHeaderPlaceChip
          environmentId={props.environmentId}
          skill={skill}
          version={version}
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
    );
  return (
    <SkillDialogView
      name={skill.inUse.name}
      reviewer={skill.reviewer}
      frozen={skill.frozen}
      waiting={skill.waiting.at(0)}
      status={status}
      pending={writing}
      freezePending={freeze.isPending}
      canAct={skill.builtIn === null || props.storeStatus !== "failed"}
      canChange={canChange}
      canRemove={changeable !== null}
      confirmRemoval={skill.builtIn === null || skill.reviewer}
      removalBase={target.base}
      removeDescription={removeDescription(skill)}
      files={
        <SkillFilesTab
          environmentId={props.environmentId}
          skillId={skill.skillId}
          version={version}
        />
      }
      history={
        <SkillHistoryTab
          environmentId={props.environmentId}
          skill={skill}
          canRestore={canChange}
          onClose={props.onClose}
        />
      }
      onClose={props.onClose}
      onReview={props.onReview}
      onFreeze={(frozen) => freeze.mutate(frozen)}
      onRemove={(base, done) => {
        if (base === null) return;
        remove.mutate(base, {
          onSuccess: (result) => {
            const written = result.kind === "written";
            done(written);
          },
        });
      }}
      reset={reset}
    />
  );
}

/**
 * Reset as its prompt offers it: the pair the prompt shows is the pair it
 * confirms, so a change to either while it is open is reported, not sent.
 */
type ResetChoice = {
  readonly shown: SkillRestore;
  readonly onConfirm: (confirmed: SkillRestore, done: () => void) => void;
};

/** Presentation and controls shared by in-use and following copies. */
type Confirmation =
  | { readonly kind: "remove"; readonly base: string | null }
  | { readonly kind: "reset"; readonly pair: SkillRestore };

function confirmationFor(
  choice: "remove" | "reset",
  base: string | null,
  reset: ResetChoice | null,
): Confirmation | null {
  if (choice === "remove") return { kind: "remove", base };
  return reset === null ? null : { kind: "reset", pair: reset.shown };
}

type SkillDialogViewProps = {
  readonly name: string;
  readonly reviewer: boolean;
  readonly frozen: boolean;
  readonly waiting: WaitingChange | undefined;
  readonly status: ReactNode;
  readonly pending: boolean;
  readonly freezePending: boolean;
  readonly canAct: boolean;
  readonly canChange: boolean;
  readonly canRemove: boolean;
  readonly confirmRemoval: boolean;
  readonly removalBase: string | null;
  readonly removeDescription: string;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
  readonly onFreeze: (frozen: boolean) => void;
  readonly onRemove: (
    base: string | null,
    done: (written: boolean) => void,
  ) => void;
  readonly reset: ResetChoice | null;
};

export function SkillDialogView(props: SkillDialogViewProps): ReactNode {
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const eligible = props.reviewer && props.canAct;
  const showRemoval =
    confirm?.kind === "remove" &&
    props.confirmRemoval &&
    props.canAct &&
    props.canRemove;
  const showReset =
    confirm?.kind === "reset" && eligible && props.reset !== null;
  if (confirm !== null && !showRemoval && !showReset) setConfirm(null);
  const remove = (base: string | null): void =>
    props.onRemove(base, (written) => {
      setConfirm(null);
      if (written) props.onClose();
    });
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
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {props.name}
            </DialogTitle>
            <FrozenMark reviewer={props.reviewer} frozen={props.frozen} />
            {props.status}
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            {props.reviewer ? (
              <>
                <label className="flex items-center gap-2 font-medium">
                  <Switch
                    checked={props.frozen}
                    disabled={props.pending || !props.canAct}
                    onCheckedChange={props.onFreeze}
                  />
                  Frozen {props.freezePending ? <MutedAgentSpinner /> : null}
                </label>
                <InfoTip label={FROZEN_SWITCH_TOOLTIP} mark="info" side="top" />
              </>
            ) : null}
            <SkillDialogMenu
              {...props}
              onConfirm={(choice) =>
                setConfirm(
                  confirmationFor(choice, props.removalBase, props.reset),
                )
              }
              remove={() => remove(props.removalBase)}
            />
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
        <SkillWaitingBanner {...props} />
        <SkillDialogTabs {...props} />
      </DialogContent>
      <SkillConfirmation
        view={props}
        confirm={confirm}
        showRemoval={showRemoval}
        showReset={showReset}
        onDismiss={() => setConfirm(null)}
        onRemove={remove}
      />
    </Dialog>
  );
}

function SkillConfirmation(props: {
  readonly view: SkillDialogViewProps;
  readonly confirm: Confirmation | null;
  readonly showRemoval: boolean;
  readonly showReset: boolean;
  readonly onDismiss: () => void;
  readonly onRemove: (base: string | null) => void;
}): ReactNode {
  return (
    <ConfirmDestructiveDialog
      open={props.showRemoval || props.showReset}
      onOpenChange={(open) => {
        if (!open) props.onDismiss();
      }}
      title={
        props.showReset
          ? `Reset ${props.view.name}?`
          : removeTitle(props.view.name)
      }
      description={
        props.showReset
          ? "It follows Traycer again. Your changes stay in History."
          : props.view.removeDescription
      }
      cascadeSummary={null}
      actionLabel={props.showReset ? "Reset" : "Remove"}
      isPending={props.view.pending}
      blockedReason={props.view.canChange ? null : ""}
      onConfirm={() => {
        if (!props.view.canChange) return;
        if (
          props.showReset &&
          props.view.reset !== null &&
          props.confirm?.kind === "reset"
        )
          props.view.reset.onConfirm(props.confirm.pair, props.onDismiss);
        else if (props.showRemoval && props.confirm?.kind === "remove")
          props.onRemove(props.confirm.base);
      }}
    />
  );
}

function SkillDialogMenu(
  props: SkillDialogViewProps & {
    readonly onConfirm: (choice: "remove" | "reset") => void;
    readonly remove: () => void;
  },
): ReactNode {
  return props.canRemove ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="muted" size="icon-sm" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.reset !== null ? (
          <DropdownMenuItem
            disabled={props.pending || !props.canAct || !props.canChange}
            onSelect={() => props.onConfirm("reset")}
          >
            Reset
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          variant="destructive"
          disabled={props.pending || !props.canAct || !props.canChange}
          onSelect={() => {
            if (props.confirmRemoval) props.onConfirm("remove");
            else props.remove();
          }}
        >
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
}

function SkillWaitingBanner(props: SkillDialogViewProps): ReactNode {
  const waiting = props.waiting;
  return waiting === undefined ? null : (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 py-1.5 ps-4 pe-3">
      <p className="min-w-0 flex-1 wrap-anywhere">
        {waiting.by.traycer
          ? "Traycer has an update."
          : waitingLine(authorName(waiting.by), waiting.gone)}
      </p>
      {props.reviewer ? (
        <Button type="button" size="sm" onClick={() => props.onReview(waiting)}>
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
  );
}

function SkillDialogTabs(props: SkillDialogViewProps): ReactNode {
  return (
    <Tabs defaultValue="skill" className="min-h-0 flex-1 gap-0">
      <div className="shrink-0 px-4 pt-2">
        <TabsList variant="line" className="w-full justify-start">
          <TabsTrigger value="skill" className="flex-none">
            Skill
          </TabsTrigger>
          {props.history === null ? null : (
            <TabsTrigger value="history" className="flex-none">
              History
            </TabsTrigger>
          )}
        </TabsList>
      </div>
      <TabsContent value="skill" className="flex min-h-0 flex-col">
        {props.files}
      </TabsContent>
      {props.history === null ? null : (
        <TabsContent value="history" className="flex min-h-0 flex-col">
          {props.history}
        </TabsContent>
      )}
    </Tabs>
  );
}

function FrozenMark(props: {
  readonly reviewer: boolean;
  readonly frozen: boolean;
}): ReactNode {
  return !props.reviewer && props.frozen ? (
    <InfoTip label={FROZEN_LOCK_TOOLTIP} mark="lock" side="top" />
  ) : null;
}
