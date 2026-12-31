import { useState, type ReactNode } from "react";
import { Layers, RotateCcw, SlidersHorizontal } from "lucide-react";
import {
  OverflowButtonTooltip,
  TruncatedTextWithTooltip,
} from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type HostValueSourceKind = "inherited" | "overridden" | "host-only";

const SOURCE_ICONS = {
  inherited: Layers,
  overridden: SlidersHorizontal,
  "host-only": SlidersHorizontal,
} as const;

export function OwnSettingsLabel({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      data-host-override-only-tag=""
      className="inline-flex min-w-0 items-center gap-1"
    >
      <SlidersHorizontal className="size-3 shrink-0" aria-hidden />
      {children}
    </span>
  );
}

const SOURCE_WORDS = {
  overridden: "This host only",
  "host-only": "This host only",
} as const;

/** Where the value a host view shows comes from: one label per row. */
export function HostValueSource(props: {
  readonly kind: HostValueSourceKind;
  readonly environmentName: string;
  readonly className: string | undefined;
}): ReactNode {
  const { kind } = props;
  const Icon = SOURCE_ICONS[kind];
  return (
    <span
      data-testid="host-value-source"
      data-source={kind}
      data-host-override-only-tag={kind === "inherited" ? undefined : ""}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1 text-ui-xs",
        kind === "inherited" && "text-muted-foreground",
        props.className,
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <TruncatedTextWithTooltip
        text={
          kind === "inherited"
            ? `From ${props.environmentName}`
            : SOURCE_WORDS[kind]
        }
        className="min-w-0 truncate"
      />
    </span>
  );
}

/** A value as the reset preview shows it: text, or a masked secret. */
export interface ResetPreviewValue {
  readonly text: string;
  readonly mono: boolean;
}

/**
 * `Use default` on an overridden host row. It opens a preview of what the
 * environment's value will replace before the override is removed.
 */
export function UseDefaultButton(props: {
  readonly hostName: string;
  readonly environmentName: string;
  readonly settingName: string;
  readonly current: ResetPreviewValue;
  readonly fallback: ResetPreviewValue;
  /** Overrides the confirm label, e.g. `Turn on for Pro` for a switch. */
  readonly confirmLabel: string | null;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // A WebKit click does not focus the button, so the dialog is told where to
  // return focus.
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const label = `Use ${props.environmentName}’s`;
  return (
    <>
      <OverflowButtonTooltip label={label}>
        <Button
          ref={setTrigger}
          type="button"
          size="sm"
          variant="ghost"
          className="max-w-full"
          disabled={props.disabled}
          data-testid="use-default-button"
          onClick={() => setOpen(true)}
        >
          <RotateCcw className="size-3.5" aria-hidden />
          <span className="truncate">{label}</span>
        </Button>
      </OverflowButtonTooltip>
      <UseDefaultDialog
        open={open}
        returnFocusTo={trigger}
        onOpenChange={setOpen}
        hostName={props.hostName}
        environmentName={props.environmentName}
        settingName={props.settingName}
        current={props.current}
        fallback={props.fallback}
        confirmLabel={props.confirmLabel}
        onConfirm={() => {
          setOpen(false);
          props.onConfirm();
        }}
      />
    </>
  );
}

function UseDefaultDialog(props: {
  readonly open: boolean;
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly hostName: string;
  readonly environmentName: string;
  readonly settingName: string;
  readonly current: ResetPreviewValue;
  readonly fallback: ResetPreviewValue;
  readonly confirmLabel: string | null;
  readonly onConfirm: () => void;
}): ReactNode {
  const { hostName, environmentName } = props;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        showCloseButton={false}
        returnFocusTo={props.returnFocusTo}
        className="flex w-[min(92vw,26rem)] flex-col sm:max-w-md"
        data-testid="use-default-dialog"
      >
        <div className="flex flex-col gap-3 px-5 pt-5 pb-4">
          <DialogTitle className="flex min-w-0 items-center gap-2 wrap-anywhere">
            <RotateCcw className="size-4 shrink-0" aria-hidden />
            {`Use the ${environmentName} default?`}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {`This resets ${props.settingName} on ${hostName}. Other hosts keep their settings.`}
          </DialogDescription>
          <dl className="divide-y divide-border/60 rounded-lg border border-border/60 bg-foreground/3 text-ui-sm">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
              <dt className="text-muted-foreground">{`On ${hostName} now`}</dt>
              <dd
                data-testid="use-default-current"
                className={cn(
                  "min-w-0 text-muted-foreground line-through wrap-anywhere",
                  props.current.mono && "font-mono",
                )}
              >
                {props.current.text}
              </dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
              <dt className="text-muted-foreground">{`From ${environmentName}`}</dt>
              <dd
                data-testid="use-default-fallback"
                className={cn(
                  "min-w-0 font-medium wrap-anywhere",
                  props.fallback.mono && "font-mono",
                )}
              >
                {props.fallback.text}
              </dd>
            </div>
          </dl>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border/60 bg-foreground/3 px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => props.onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-w-full min-w-0"
            data-testid="use-default-confirm"
            onClick={props.onConfirm}
          >
            <span className="truncate">
              {props.confirmLabel ??
                `Use ${props.fallback.text} on ${hostName}`}
            </span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
