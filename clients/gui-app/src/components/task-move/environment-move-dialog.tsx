import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import type { TargetOption } from "@/lib/task-move/scoped-task-move";
import { Laptop, Server } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface TaskDestinationPreview {
  readonly destinationId: string;
  readonly computerId: string;
  readonly computers: readonly TargetOption[];
  readonly adoptionAllowed: boolean;
  readonly description: string;
  readonly audience: string;
  readonly changes: string;
  readonly bots: readonly {
    readonly id: string;
    readonly name: string;
    readonly channels: string;
    readonly paused: boolean;
  }[];
  readonly hasSandboxes: boolean;
}

interface MoveDialogProps {
  readonly title: string;
  readonly source: JoinedEnvironment;
  readonly destinations: readonly JoinedEnvironment[];
  readonly preview: TaskDestinationPreview;
  readonly pending: boolean;
  readonly loading?: boolean;
  readonly onRetry?: (() => void) | null;
  readonly onTarget: (id: string) => void;
  readonly onComputer: (id: string) => void;
  readonly onClose: () => void;
  readonly onConfirm: (preview: TaskDestinationPreview) => void;
}

function canConfirm(
  props: MoveDialogProps,
  allowed: boolean,
  host: TargetOption | undefined,
) {
  return (
    allowed &&
    props.preview.adoptionAllowed &&
    host !== undefined &&
    !props.pending &&
    !props.loading &&
    !props.onRetry
  );
}

function canReceive(target: MoveDialogProps["destinations"][number]) {
  return (
    target.capabilities.includes("useComputer") &&
    target.capabilities.includes("read") &&
    target.capabilities.includes("moveTaskIn")
  );
}

function MoveDestinations(
  props: Pick<
    MoveDialogProps,
    "source" | "destinations" | "onTarget" | "pending" | "preview"
  > & { canLeave: boolean },
) {
  const { source, destinations, canLeave } = props;
  return (
    <RadioGroup
      aria-label="Environment"
      value={props.preview.destinationId}
      onValueChange={props.onTarget}
      disabled={props.pending || !canLeave}
    >
      {[source, ...destinations].map((row) => {
        const current = row.id === source.id;
        const restricted = !current && !canReceive(row);
        return (
          <label key={row.id} className="flex flex-wrap items-center gap-2">
            <RadioGroupItem
              value={row.id}
              disabled={current || restricted || !canLeave || props.pending}
            />
            <span className={restricted ? "text-muted-foreground" : undefined}>
              {environmentLabel(row)}
            </span>
            {current ? <Sub>Current</Sub> : null}
          </label>
        );
      })}
    </RadioGroup>
  );
}

function MoveEffects({
  preview,
  source,
  destination,
}: {
  readonly preview: TaskDestinationPreview;
  readonly source: string;
  readonly destination: string;
}) {
  return (
    <>
      {preview.audience || preview.changes ? (
        <OverviewRow label="Access" action={null}>
          <p>{preview.audience}</p>
          <Sub>{preview.changes}</Sub>
        </OverviewRow>
      ) : null}
      {preview.bots.length > 0 ? (
        <OverviewRow label="Bots" action={null}>
          {preview.bots.map((bot) => (
            <div key={bot.id}>
              <p>{bot.paused ? `${bot.name} pauses.` : bot.name}</p>
              {bot.paused && bot.channels ? (
                <Sub>
                  It stops listening in {bot.channels} until you set up the
                  channel again in {destination}.
                </Sub>
              ) : null}
            </div>
          ))}
        </OverviewRow>
      ) : null}
      {preview.hasSandboxes ? (
        <OverviewRow label="Sandboxes" action={null}>
          This task’s sandboxes stay in {source}.
        </OverviewRow>
      ) : null}
    </>
  );
}

export function EnvironmentMoveDialog(props: MoveDialogProps) {
  const { preview, source, destinations } = props;
  const target = destinations.find((row) => row.id === preview.destinationId);
  if (!target || target.id === source.id) return null;
  const canLeave =
    source.capabilities.includes("read") &&
    source.capabilities.includes("moveTaskOut");
  const allowed = canLeave && canReceive(target);
  const host = preview.computers.find(
    (option) => option.hostId === preview.computerId,
  );
  const ready = canConfirm(props, allowed, host);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={!props.pending}
        className="flex max-h-[calc(var(--spacing-safe-dvh)-2rem)] flex-col sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>Move “{props.title}”</DialogTitle>
          <DialogDescription>{preview.description}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-5 py-4 text-ui-sm">
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] rounded-md border">
            <OverviewRow label="Move to" action={null}>
              <MoveDestinations {...props} canLeave={canLeave} />
            </OverviewRow>
            {allowed ? (
              <>
                <ComputerSelectRow
                  selected={host}
                  options={preview.computers}
                  disabled={props.pending}
                  onPickTarget={props.onComputer}
                />
                <MoveEffects
                  preview={preview}
                  source={source.name}
                  destination={target.name}
                />
              </>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <span className="mr-auto self-center text-ui-xs text-muted-foreground">
            Local folders stay on their computers.
          </span>
          {props.onRetry ? (
            <Button variant="ghost" onClick={props.onRetry}>
              Check again
            </Button>
          ) : null}
          <Button
            variant="ghost"
            disabled={props.pending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button disabled={!ready} onClick={() => props.onConfirm(preview)}>
            {props.loading || props.pending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Move to {target.name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OverviewRow(props: {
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

function Sub(props: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  return (
    <span
      className={cn("block text-ui-xs text-muted-foreground", props.className)}
    >
      {props.children}
    </span>
  );
}

function ComputerLabel({ option }: { readonly option: TargetOption }) {
  const Icon = option.sandbox ? Server : Laptop;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn(
          "size-1.75 shrink-0 rounded-full",
          option.dotKind === "online"
            ? "bg-success"
            : "border border-muted-foreground/60",
        )}
      />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">{option.label}</span>
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        · {option.statusLabel}
      </span>
    </span>
  );
}
function ComputerSelectRow(props: {
  readonly selected: TargetOption | undefined;
  readonly options: readonly TargetOption[];
  readonly disabled: boolean;
  readonly onPickTarget: (hostId: string) => void;
}) {
  return (
    <OverviewRow label="Computer" action={null}>
      <Select
        value={props.selected?.hostId ?? ""}
        disabled={props.disabled || props.options.length === 0}
        onValueChange={props.onPickTarget}
      >
        <SelectTrigger
          className="w-full"
          aria-label="Computer"
          data-testid="task-move-computer-select"
        >
          {props.selected ? (
            <ComputerLabel option={props.selected} />
          ) : (
            <SelectValue placeholder="Choose computer" />
          )}
        </SelectTrigger>
        <SelectContent>
          {props.options.map((option) => (
            <SelectItem key={option.hostId} value={option.hostId}>
              <ComputerLabel option={option} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </OverviewRow>
  );
}
