import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { ChevronRight } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  MoveChoiceRow,
  MoveOverview,
} from "@/lib/task-move/task-move-overview";

/**
 * The move dialog's two screens, drawn from a {@link MoveOverview} alone so
 * the same model renders in the app and in the browser fixture. The overview
 * opens with a short "Checking" state, asks only what it cannot pick itself
 * ("Your choice" rows) and counts what is left; "Change" is a detail of it
 * whose title leads back.
 */

/**
 * The dialog itself takes focus on open, as a sheet does: no control shows a
 * focus ring at rest, and Tab reaches the first one.
 */
function focusDialogItself(event: Event): void {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/** The move dialog's box: 40rem wide like the move sheet, body between bands. */
export function TaskMoveDialogContent(props: {
  /** A start is on its way: the dialog cannot be closed until it answers. */
  readonly closeDisabled: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogContent
      layout="banded"
      closeDisabled={props.closeDisabled}
      className="flex max-h-[min(85dvh,48rem)] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
      onOpenAutoFocus={focusDialogItself}
    >
      {props.children}
    </DialogContent>
  );
}

export interface TaskMoveOverviewActions {
  readonly onChange: () => void;
  readonly onOfflineAnswer: (chatId: string, answer: "sync" | "leave") => void;
  readonly onFolderAnswer: (
    folderKey: string,
    answer: "bring" | "leave",
  ) => void;
  readonly onPickTarget: (hostId: string) => void;
  readonly onTogglePrivate: (chatId: string) => void;
  readonly onToggleUnpushed: () => void;
  readonly onCheckAgain: () => void;
  readonly onCancel: () => void;
  readonly onStart: () => void;
}

export function TaskMoveOverviewView(props: {
  readonly taskTitle: string;
  /** Where it goes: a team's name, or "Personal" with `toPerson`. */
  readonly teamName: string;
  /** The person taking a team's task, onto their own computer. */
  readonly toPerson: boolean;
  /** `null` while the overview is still checking. */
  readonly overview: MoveOverview | null;
  readonly bringUnpushedWork: boolean;
  readonly starting: boolean;
  /** Back from Change: focus returns to its control. */
  readonly focusChange: boolean;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { overview, actions, teamName } = props;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Move “{props.taskTitle}” to {teamName}
        </DialogTitle>
        <DialogDescription>
          {props.toPerson
            ? "You will own this task. Its agents move to your computer and carry on from where they are."
            : `${teamName} will own this task. Its agents move to a team computer and carry on from where they are.`}
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-testid="task-move-overview"
      >
        {overview === null ? (
          <p
            className="flex items-center gap-2 text-muted-foreground"
            data-testid="task-move-checking"
          >
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
            Checking agents, folders and unpushed work
          </p>
        ) : (
          <OverviewBody
            overview={overview}
            teamName={teamName}
            bringUnpushedWork={props.bringUnpushedWork}
            focusChange={props.focusChange}
            actions={actions}
          />
        )}
      </div>
      <DialogFooter className="items-center">
        <span
          className="flex-1 text-ui-xs text-muted-foreground"
          aria-live="polite"
          data-testid="task-move-choices-left"
        >
          {choicesLeftWords(overview)}
        </span>
        <Button
          type="button"
          variant="ghost"
          disabled={props.starting}
          onClick={actions.onCancel}
        >
          Cancel
        </Button>
        {overview === null ? null : (
          <Button
            type="button"
            disabled={overview.plan === null || props.starting}
            aria-busy={props.starting}
            onClick={actions.onStart}
            data-testid="task-move-start"
          >
            {props.starting ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {overview.moveLabel}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function OverviewBody(props: {
  readonly overview: MoveOverview;
  readonly teamName: string;
  readonly bringUnpushedWork: boolean;
  readonly focusChange: boolean;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { overview, actions } = props;
  const [privateOpen, setPrivateOpen] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const { focusChange } = props;
  useEffect(() => {
    if (focusChange) changeRef.current?.focus();
  }, [focusChange]);
  const stays = overview.staysWithYou;
  return (
    <>
      {overview.blockers.map((blocker) => (
        <p
          key={blocker}
          className="text-foreground"
          data-testid="task-move-blocker"
        >
          {blocker}
        </p>
      ))}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] rounded-md border">
        <OverviewRow
          label="Goes to"
          action={
            <ChangeButton
              ref={changeRef}
              label="Change computer"
              onClick={actions.onChange}
            />
          }
        >
          <p>{overview.goesTo}</p>
          <Sub>{overview.runsOn}</Sub>
          {overview.reposNeeded === null ? null : (
            <Sub>{overview.reposNeeded}</Sub>
          )}
        </OverviewRow>
        <OverviewRow
          label="Comes along"
          action={
            <ChangeButton
              ref={undefined}
              label="Change what comes along"
              onClick={actions.onChange}
            />
          }
        >
          <p>{overview.comesAlong}</p>
          {overview.comesAlongSub.length > 0 ? (
            <Sub>{overview.comesAlongSub}</Sub>
          ) : null}
        </OverviewRow>
        {overview.unpushed === null ? null : (
          <SubRow>
            <LabelledControl
              label={overview.unpushed.label}
              sub={overview.unpushed.sub}
              testId="task-move-unpushed"
              control={{
                kind: "checkbox",
                checked: props.bringUnpushedWork,
                disabled: false,
                onToggle: actions.onToggleUnpushed,
              }}
            />
          </SubRow>
        )}
        {overview.choices.map((row) => (
          <ChoiceRow key={choiceKey(row)} row={row} actions={actions} />
        ))}
        {stays === null ? null : (
          <>
            <OverviewRow
              label="Stays with you"
              action={
                stays.privateAgents.length === 0 ? null : (
                  <Button
                    type="button"
                    variant="muted"
                    size="xs"
                    aria-expanded={privateOpen}
                    onClick={() => setPrivateOpen((open) => !open)}
                  >
                    {privateOpen ? "Hide" : "Share some"}
                  </Button>
                )
              }
            >
              <p>{stays.value}</p>
            </OverviewRow>
            {privateOpen ? (
              <SubRow>
                <div className="flex flex-col gap-2">
                  {stays.privateAgents.map((agent, index) => (
                    <LabelledControl
                      key={agent.chatId}
                      label={agent.title}
                      sub={
                        agent.refusal ?? (index === 0 ? stays.tickSub : null)
                      }
                      testId="task-move-private-agent"
                      control={{
                        kind: "checkbox",
                        checked: agent.ticked,
                        disabled: agent.refusal !== null,
                        onToggle: () => actions.onTogglePrivate(agent.chatId),
                      }}
                    />
                  ))}
                </div>
              </SubRow>
            ) : null}
          </>
        )}
        {overview.losesAccess === null ? null : (
          <OverviewRow label="Loses access" action={null}>
            <p>{overview.losesAccess}</p>
          </OverviewRow>
        )}
        {overview.staysBehind.length === 0 ? null : (
          <OverviewRow label="Stays behind" action={null}>
            {overview.staysBehind.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </OverviewRow>
        )}
      </div>
      {overview.notes.map((note) => (
        <Sub key={note}>{note}</Sub>
      ))}
      <Sub>{overview.undoLine}</Sub>
    </>
  );
}

function choicesLeftWords(overview: MoveOverview | null): string | null {
  if (overview === null || overview.choicesLeft === 0) return null;
  return overview.choicesLeft === 1
    ? "1 choice left"
    : `${String(overview.choicesLeft)} choices left`;
}

function choiceKey(row: MoveChoiceRow): string {
  return row.kind === "offline-agent"
    ? `chat:${row.chatId}`
    : `${row.kind}:${row.folderKey}`;
}

function ChoiceRow(props: {
  readonly row: MoveChoiceRow;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { row, actions } = props;
  const questionId = useId();
  switch (row.kind) {
    case "offline-agent":
      return (
        <OverviewRow label="Your choice" action={null}>
          <p id={questionId}>{row.question}</p>
          <RadioGroup
            aria-labelledby={questionId}
            value={row.answer ?? ""}
            onValueChange={(value) => {
              if (value === "sync" || value === "leave") {
                actions.onOfflineAnswer(row.chatId, value);
              }
            }}
            className="mt-2"
          >
            <RadioOption
              value="sync"
              label="Move its last synced copy"
              sub={`Newer work on ${row.computerLabel} stays there.`}
            />
            <RadioOption
              value="leave"
              label="Leave it with me"
              sub={row.leaveSub}
            />
          </RadioGroup>
        </OverviewRow>
      );
    case "no-remote":
      return (
        <OverviewRow label="Your choice" action={null}>
          <p id={questionId}>{row.question}</p>
          <RadioGroup
            aria-labelledby={questionId}
            value={row.answer ?? ""}
            onValueChange={(value) => {
              if (value === "bring" || value === "leave") {
                actions.onFolderAnswer(row.folderKey, value);
              }
            }}
            className="mt-2"
          >
            <RadioOption
              value="bring"
              label={row.copyLabel}
              sub={row.copySub}
            />
            <RadioOption
              value="leave"
              label={row.leaveLabel}
              sub={row.leaveSub}
            />
          </RadioGroup>
        </OverviewRow>
      );
    case "repo-missing":
      return (
        <OverviewRow label="Your choice" action={null}>
          <p id={questionId}>{row.question}</p>
          <RadioGroup
            aria-labelledby={questionId}
            value={row.answer ?? ""}
            onValueChange={(value) => {
              if (value === "leave")
                actions.onFolderAnswer(row.folderKey, value);
              else if (row.sandbox !== null) {
                actions.onPickTarget(row.sandbox.hostId);
              }
            }}
            className="mt-2"
          >
            {row.sandbox === null ? null : (
              <RadioOption
                value="sandbox"
                label={`Use ${row.sandbox.label}`}
                sub={row.sandbox.sub}
              />
            )}
            <RadioOption
              value="leave"
              label="Move its agents without code"
              sub={row.withoutCodeSub}
            />
          </RadioGroup>
          <CheckAgainLine text={row.addFirst} onClick={actions.onCheckAgain} />
        </OverviewRow>
      );
    case "folder-busy":
      return (
        <OverviewRow label="Your choice" action={null}>
          <p id={questionId}>{row.question}</p>
          <RadioGroup
            aria-labelledby={questionId}
            value={row.answer ?? ""}
            onValueChange={(value) => {
              if (value === "leave")
                actions.onFolderAnswer(row.folderKey, value);
            }}
            className="mt-2"
          >
            <RadioOption
              value="leave"
              label="Move its agents without code"
              sub="Its unpushed work stays where it is."
            />
          </RadioGroup>
          <CheckAgainLine
            text={row.finishFirst}
            onClick={actions.onCheckAgain}
          />
        </OverviewRow>
      );
  }
}

function CheckAgainLine(props: {
  readonly text: string;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
      {props.text}
      <Button
        type="button"
        variant="plain-link"
        size="inline"
        onClick={props.onClick}
      >
        Check again
      </Button>
    </p>
  );
}

function RadioOption(props: {
  readonly value: string;
  readonly label: string;
  readonly sub: string;
}): ReactNode {
  return (
    <LabelledControl
      label={props.label}
      sub={props.sub}
      testId={undefined}
      control={{ kind: "radio", value: props.value }}
    />
  );
}

/** A tick or a radio with its name and one grey line under it. */
export function LabelledControl(props: {
  readonly label: string;
  readonly sub: string | null;
  readonly testId: string | undefined;
  readonly control:
    | {
        readonly kind: "checkbox";
        readonly checked: boolean;
        readonly disabled: boolean;
        readonly onToggle: () => void;
      }
    | { readonly kind: "radio"; readonly value: string };
}): ReactNode {
  const id = useId();
  const { control } = props;
  return (
    <div className="flex gap-2.5" data-testid={props.testId}>
      {control.kind === "checkbox" ? (
        <Checkbox
          id={id}
          checked={control.checked}
          disabled={control.disabled}
          onCheckedChange={control.onToggle}
          className="mt-0.5"
        />
      ) : (
        <RadioGroupItem id={id} value={control.value} className="mt-0.5" />
      )}
      <label htmlFor={id}>
        <span className="block font-medium">{props.label}</span>
        {props.sub === null ? null : <Sub>{props.sub}</Sub>}
      </label>
    </div>
  );
}

function ChangeButton({
  ref,
  label,
  onClick,
}: {
  readonly ref: Ref<HTMLButtonElement> | undefined;
  /** What it changes, for the buttons' list a screen reader reads. */
  readonly label: string;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      ref={ref}
      type="button"
      variant="muted"
      size="xs"
      aria-label={label}
      onClick={onClick}
    >
      Change
    </Button>
  );
}

/** One line of the overview: grey label, what it says, an action. */
export function OverviewRow(props: {
  readonly label: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="col-span-3 grid grid-cols-subgrid items-start gap-x-3 border-t px-3 py-2.5 first:border-t-0"
      data-testid="task-move-row"
    >
      <p className="text-ui-xs leading-5 text-muted-foreground">
        {props.label}
      </p>
      <div className="min-w-0">{props.children}</div>
      <div>{props.action}</div>
    </div>
  );
}

/** A row that belongs to the one above it, under its text column. */
function SubRow(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="col-span-3 grid grid-cols-subgrid gap-x-3 border-t px-3 pt-2.5 pb-3">
      <div className="col-start-2">{props.children}</div>
    </div>
  );
}

export function Sub(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="block text-ui-xs text-muted-foreground">
      {props.children}
    </span>
  );
}

export function TaskMoveChangeView(props: {
  readonly teamName: string;
  readonly overview: MoveOverview;
  readonly onBack: () => void;
  readonly onPickTarget: (hostId: string) => void;
  readonly onFolderAnswer: (
    folderKey: string,
    answer: "bring" | "leave",
  ) => void;
  readonly onReset: () => void;
  /** Reached from the overview: focus starts on the way back. */
  readonly focusCrumb: boolean;
}): ReactNode {
  const { overview, focusCrumb } = props;
  const crumbRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusCrumb) crumbRef.current?.focus();
  }, [focusCrumb]);
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-1.5">
          <Button
            ref={crumbRef}
            type="button"
            variant="plain-link"
            size="inline"
            onClick={props.onBack}
            data-testid="task-move-crumb"
          >
            {overview.moveLabel}
          </Button>
          <ChevronRight
            className="size-3.5 text-muted-foreground"
            aria-hidden
          />
          <span>Where it runs</span>
        </DialogTitle>
        <DialogDescription>
          Only if you want something different from what we picked.
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-testid="task-move-change"
      >
        <section className="flex flex-col gap-2">
          <Overline>Computer</Overline>
          <Select
            value={overview.target?.hostId ?? ""}
            onValueChange={props.onPickTarget}
          >
            <SelectTrigger className="w-full" aria-label="Computer">
              <SelectValue placeholder={overview.noTargetLabel} />
            </SelectTrigger>
            <SelectContent>
              {overview.targetOptions.map((option) => (
                <SelectItem
                  key={option.hostId}
                  value={option.hostId}
                  disabled={!option.pickable}
                >
                  {option.label}
                  {option.note.length > 0 ? (
                    <span className="text-muted-foreground">
                      · {option.note}
                    </span>
                  ) : null}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </section>
        {overview.folders.length === 0 ? null : (
          <section className="flex flex-col gap-2">
            <Overline>{overview.foldersLabel}</Overline>
            <ul className="flex flex-col rounded-md border">
              {overview.folders.map((folder) => (
                <li
                  key={folder.folderKey}
                  className="flex items-center gap-3 border-t px-3 py-2.5 first:border-t-0"
                  data-testid="task-move-folder"
                >
                  <span className="min-w-0 flex-1">
                    {/* A long repository name shrinks; the copy's branch,
                        which tells two copies apart, never does. */}
                    <TooltipWrapper
                      label={folder.name}
                      side="top"
                      sideOffset={undefined}
                      align="start"
                    >
                      <span className="flex min-w-0 font-medium">
                        <span className="truncate">
                          {folder.repositoryName}
                        </span>
                        {folder.copyName === null ? null : (
                          <span
                            className="shrink-0 whitespace-pre"
                            data-testid="task-move-folder-copy"
                          >
                            {` · ${folder.copyName}`}
                          </span>
                        )}
                      </span>
                    </TooltipWrapper>
                    <Sub>{folder.sub}</Sub>
                  </span>
                  <span className="flex w-full max-w-60 justify-end">
                    {folder.options.length === 0 ? (
                      <span
                        className={
                          folder.isPath
                            ? "truncate font-mono text-ui-xs"
                            : "truncate"
                        }
                      >
                        {folder.value}
                      </span>
                    ) : (
                      <Select
                        value={folder.answer ?? ""}
                        onValueChange={(value) => {
                          if (value === "bring" || value === "leave") {
                            props.onFolderAnswer(folder.answerKey, value);
                          }
                        }}
                      >
                        <SelectTrigger
                          className="w-full"
                          aria-label={`${folder.name} on the team computer`}
                        >
                          <SelectValue placeholder="Not chosen yet" />
                        </SelectTrigger>
                        <SelectContent>
                          {folder.options.map((option) => (
                            <SelectItem
                              key={option.answer}
                              value={option.answer}
                            >
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <Sub>Each agent goes back on the branch it was on.</Sub>
          </section>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={props.onReset}>
          Reset to our picks
        </Button>
        <Button type="button" onClick={props.onBack}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}

function Overline(props: { readonly children: ReactNode }): ReactNode {
  return (
    <p className="text-overline font-medium tracking-wide text-muted-foreground uppercase">
      {props.children}
    </p>
  );
}
