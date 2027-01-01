import {
  useState,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { moveDialogSize } from "@/components/task-move/task-move-frame";
import { useIsMobileViewportWhen } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import { Laptop, Server, ChevronDown } from "lucide-react";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { MovePairLayout, MoveFolderPairs } from "./move-folder-pairs";
import type { MoveWorkspace } from "./use-move-workspace";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { HostOptionRow } from "@/components/settings/host-scope/host-option-row";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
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

function DestinationList(props: {
  readonly hosts: readonly HostScopeOption[];
  readonly selectedId: string | null;
  readonly onChoose: (hostId: string) => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const choices = props.hosts.map((host) =>
    hostChoice(host, {
      inTask: false,
      disabled: false,
      immediate: true,
      consequence: hostChoiceConsequence(host, "transfer"),
      mode: "transfer",
    }),
  );
  return (
    <HostChoiceList
      choices={choices}
      selectedId={props.selectedId}
      recentIds={[]}
      heading=""
      alwaysShowSearch
      onChoose={props.onChoose}
      onDismiss={props.onDismiss}
      renderRow={(choice: HostChoice) => {
        const host = props.hosts.find((row) => row.hostId === choice.hostId);
        return host === undefined ? null : (
          <HostOptionRow host={host} choiceName={choice.name} />
        );
      }}
      footer={null}
      refreshControl={null}
    />
  );
}

export interface MoveDialogProps {
  readonly renderPreview?: (boundary: HTMLElement | null) => ReactNode;
  readonly moveLabel?: string;
  readonly title: string;
  readonly description: string;
  readonly source: HostScopeOption | null;
  readonly target: HostScopeOption | null;
  readonly hosts: readonly HostScopeOption[];
  readonly showPicker: boolean;
  readonly checking: boolean;
  readonly note: string | null;
  readonly onChoose: (hostId: string) => void;
  readonly workspace: MoveWorkspace | null;
  readonly rejectedFolders: boolean;
  readonly moving: boolean;
  readonly busy: boolean;
  readonly move: (() => void) | null;
  readonly onClose: () => void;
  readonly actions: ReactNode;
}

function HostName({
  host,
  fallback,
}: {
  host: HostScopeOption | null;
  fallback: string;
}) {
  const Icon =
    host?.kind === "sandbox" || host?.platform?.startsWith("linux")
      ? Server
      : Laptop;
  return (
    <>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-left">
        {host?.name ?? fallback}
      </span>
    </>
  );
}

const LABEL =
  "px-1.5 py-1 text-ui-xs tracking-wide text-muted-foreground uppercase";

function useHostOptionGuard(open: boolean) {
  const optionPress = useRef<{ x: number; y: number; time: number } | null>(
    null,
  );
  return (event: MouseEvent<HTMLDivElement>) => {
    if (event.type === "click" && event.detail === 0) return;
    const { clientX: x, clientY: y, timeStamp: time } = event;
    const last = optionPress.current;
    // A double click on an option must not also press the control
    // exposed underneath when the menu closes.
    if (
      last !== null &&
      time - last.time < 500 &&
      Math.hypot(x - last.x, y - last.y) < 5
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.type !== "click") return;
    optionPress.current =
      open &&
      event.target instanceof Element &&
      event.target.closest('[role="option"]') !== null
        ? { x, y, time }
        : null;
  };
}

export function MoveDialogContent({
  group,
  ...props
}: ComponentProps<typeof DialogContent> & { group: boolean }) {
  const phone = useIsMobileViewportWhen(group);
  return (
    <DialogContent
      {...props}
      fillsScreen={phone}
      className={
        group
          ? cn(
              "flex flex-col overflow-hidden",
              !phone && [moveDialogSize, "sm:max-w-none"],
            )
          : "sm:max-w-3xl"
      }
    />
  );
}

export function MoveDialog(props: MoveDialogProps) {
  const [open, setOpen] = useState(false);
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  const { workspace, target, busy, moving } = props;
  const selectedId = target?.hostId ?? null;
  const guard = useHostOptionGuard(open);
  const body = props.renderPreview
    ? "@container flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto *:shrink-0 max-sm:gap-1"
    : "@container flex min-w-0 flex-col gap-2";
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !moving) props.onClose();
      }}
    >
      <MoveDialogContent
        ref={setBoundary}
        closeDisabled={moving}
        group={!!props.renderPreview}
        onPointerDownCapture={guard}
        onClickCapture={guard}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        {props.showPicker ? (
          <div className={body}>
            <MovePairLayout
              header
              left={
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className={LABEL}>Now on</div>
                  <div className="flex h-9 items-center gap-2 rounded-md border bg-foreground/5 px-2.5">
                    <HostName host={props.source} fallback="Unavailable" />
                  </div>
                </div>
              }
              right={
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex items-baseline justify-between gap-1">
                    <div className={LABEL}>Move to</div>
                    {props.checking ? (
                      <span
                        role="status"
                        className="text-ui-xs text-muted-foreground"
                      >
                        Checking other computers…
                      </span>
                    ) : null}
                  </div>
                  <PickerPopover open={open} onOpenChange={setOpen}>
                    <PickerPopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label="Move to"
                        disabled={busy}
                        className="flex h-9 w-full items-center gap-2 rounded-md border px-2.5 hover:bg-foreground/5"
                      >
                        <HostName host={target} fallback="Choose a computer" />
                        {target?.connectable ? (
                          <span className="size-2 shrink-0 rounded-full bg-success" />
                        ) : null}
                        <ChevronDown
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      </button>
                    </PickerPopoverTrigger>
                    {open ? (
                      <PickerPopoverContent
                        sheetTitle="Move to"
                        align="start"
                        className="w-[min(24rem,calc(100vw-2rem))]"
                        layout="panel"
                      >
                        <DestinationList
                          hosts={props.hosts}
                          selectedId={selectedId}
                          onChoose={(hostId) => {
                            setOpen(false);
                            props.onChoose(hostId);
                          }}
                          onDismiss={() => setOpen(false)}
                        />
                      </PickerPopoverContent>
                    ) : null}
                  </PickerPopover>
                </div>
              }
            />
            {props.note === null ? null : (
              <p className="text-ui-sm text-muted-foreground">{props.note}</p>
            )}
            {props.renderPreview ? (
              props.renderPreview(boundary)
            ) : (
              <MovePreview
                workspace={workspace}
                target={target}
                busy={busy}
                boundary={boundary}
              />
            )}
            {props.rejectedFolders ? (
              <p role="alert" className="text-destructive">
                A selected folder or worktree is unavailable. Choose another or
                remove it.
              </p>
            ) : null}
          </div>
        ) : null}
        <DialogFooter className="flex-row flex-wrap justify-end">
          <Button variant="outline" disabled={moving} onClick={props.onClose}>
            Cancel
          </Button>
          {props.actions}
          {props.showPicker ? (
            <MoveButton
              label={props.moveLabel ?? "Move"}
              key={selectedId}
              move={workspace?.blocked ? null : props.move}
              busy={busy}
            />
          ) : null}
        </DialogFooter>
      </MoveDialogContent>
    </Dialog>
  );
}

export function MovePreview({
  workspace,
  target,
  busy,
  boundary,
}: Pick<MoveDialogProps, "workspace" | "target" | "busy"> & {
  boundary: HTMLElement | null;
}) {
  return (
    <>
      {workspace?.checking ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          Checking folders…
        </p>
      ) : null}
      {workspace?.retry ? (
        <div className="flex items-center gap-2">
          <span role="status">Couldn’t check folders.</span>
          <Button variant="outline" size="sm" onClick={workspace.retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {workspace?.needsUpdate && target !== null ? (
        <p
          role="status"
          className="min-w-0 rounded-md border border-dashed px-3.5 py-5 text-center text-ui-sm wrap-anywhere text-muted-foreground"
        >
          Update Traycer on {target.name} to choose its folders.
        </p>
      ) : null}
      {workspace?.pairs && target !== null ? (
        <fieldset
          disabled={busy || workspace.preparing}
          className="flex min-w-0 flex-col gap-2"
        >
          <MoveFolderPairs
            key={target.hostId}
            workspace={workspace}
            pairs={workspace.pairs}
            hostId={target.hostId}
            name={target.name}
            boundary={boundary}
          />
        </fieldset>
      ) : null}
    </>
  );
}

function MoveButton({
  move,
  busy,
  label,
}: Pick<MoveDialogProps, "move" | "busy"> & { label: string }) {
  return (
    <Button
      disabled={move === null || busy}
      aria-busy={busy}
      onClick={move ?? undefined}
    >
      {busy ? (
        <AgentSpinningDots
          className="shrink-0"
          testId="chat-move-spinner"
          variant={undefined}
          tone={undefined}
        />
      ) : null}
      {label}
    </Button>
  );
}
