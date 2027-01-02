import {
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Box, Check, Info, Plus, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HOVER_CARD_OPEN_DELAY_MS } from "@/components/ui/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HostChoiceFooterCardContext } from "./host-choice-footer-card";
import { HostInfoFacts } from "./host-choice-info-content";
import type { HostSwitcherNewRow } from "./host-switcher-new-rows";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "./host-switcher-portal";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
} from "./host-picker-action-row";
import { cn } from "@/lib/utils";
import { useRefreshPickerBalances } from "@/hooks/sandboxes/use-refresh-picker-balances";
import { configurationLabel } from "@/lib/sandboxes/sandbox-strings";
import type { HostSwitcherComposerMode } from "./host-switcher";
import {
  captureAccountWriteLifetime,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";

/** Changing the configuration previews its defaults. Only the New button stages it. */
export function HostSwitcherNewSandbox(props: {
  readonly composer: Pick<
    HostSwitcherComposerMode,
    | "newRows"
    | "onPickNew"
    | "onOpenShape"
    | "rememberedConfigurationKey"
    | "stagedConfigurationKey"
    | "stagedBusy"
    | "pickMode"
  >;
  readonly disabled: boolean;
  readonly onDismiss: () => void;
  readonly keepOpenOnShape?: boolean;
}): ReactNode {
  const { composer } = props;
  useRefreshPickerBalances();
  const [lifetime] = useState(captureAccountWriteLifetime);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const key =
    previewKey ??
    composer.stagedConfigurationKey ??
    composer.rememberedConfigurationKey;
  const row =
    composer.newRows.find((candidate) => candidate.configurationKey === key) ??
    composer.newRows.at(0);
  if (row === undefined) return null;
  const picked = row.configurationKey === composer.stagedConfigurationKey;
  // If a previewed configuration or its price changes mid-gesture, the
  // replacement button must receive a fresh press.
  const offerKey = JSON.stringify([
    row.configurationKey,
    row.label,
    row.subLine,
    row.disabled,
    composer.pickMode,
  ]);
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-testid="host-switcher-new-sandbox"
    >
      {composer.newRows.length > 1 ? (
        <Select
          value={row.configurationKey}
          onValueChange={setPreviewKey}
          disabled={props.disabled}
        >
          {/* Starts on the rows' icon column. */}
          <SelectTrigger
            size="xs"
            aria-label="Sandbox configuration"
            className="ms-2 mt-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}>
            {composer.newRows.map((candidate) => (
              <SelectItem
                key={candidate.configurationKey}
                value={candidate.configurationKey}
              >
                {configurationLabel(candidate.configuration)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <div className="flex min-w-0 items-center gap-1">
        <button
          key={offerKey}
          type="button"
          className={cn(HOST_PICKER_ACTION_ROW, "w-auto flex-1")}
          disabled={props.disabled || row.disabled}
          data-testid={`host-switcher-new-sandbox-${row.configurationKey}`}
          data-checked={picked || undefined}
          aria-current={picked || undefined}
          onClick={(event) => {
            // A touch press may leave focus outside the popover. A nested
            // catalogue recovery sheet needs a live return target here.
            event.currentTarget.focus({ preventScroll: true });
            if (
              accountWriteLifetimeCurrent(lifetime) &&
              composer.onPickNew(row.configurationKey) !== false
            )
              props.onDismiss();
          }}
        >
          <Plus className={HOST_PICKER_ACTION_ICON} aria-hidden />
          {/* The payer goes below a label that leaves it no room. */}
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2">
            <span className="max-w-full shrink-0 truncate">{row.label}</span>
            {row.payer === null ? null : (
              // The sub-line below ends in it.
              <span
                aria-hidden
                className="min-w-0 text-ui-xs wrap-anywhere text-muted-foreground"
              >
                {row.payer}
              </span>
            )}
          </span>
          <span className="sr-only">{row.subLine}</span>
          {picked ? <Check className="size-4 shrink-0" aria-hidden /> : null}
        </button>
        <Button
          key={`shape-${offerKey}`}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Shape of ${row.label}`}
          data-testid={`host-switcher-new-sandbox-gear-${row.configurationKey}`}
          disabled={props.disabled || row.disabled || composer.stagedBusy}
          onClick={() => {
            if (!accountWriteLifetimeCurrent(lifetime)) return;
            if (!props.keepOpenOnShape) props.onDismiss();
            composer.onOpenShape(row.configurationKey);
          }}
        >
          <Settings aria-hidden />
        </Button>
        <NewSandboxTerms key={row.configurationKey} row={row} />
      </div>
    </div>
  );
}

/**
 * The offer's size, price and payer. A hover shows them while the pointer is
 * on the button; a press keeps them until Escape, a press outside or focus
 * leaving.
 */
function NewSandboxTerms(props: {
  readonly row: HostSwitcherNewRow;
}): ReactNode {
  const { row } = props;
  const [shown, setShown] = useState<"hover" | "pinned" | null>(null);
  const timer = useRef<number | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const cancel = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = (): void => {
    cancel();
    // Only a card that took focus hands it back; a hovered one never had it.
    if (panel.current?.contains(document.activeElement))
      trigger.current?.focus({ preventScroll: true });
    setShown(null);
  };
  useEffect(() => cancel, []);
  const open = shown !== null;
  const closeOnEscape = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.isComposing) return;
    // An open select sits above the card and takes Escape first.
    if (document.querySelector('[data-slot="select-content"]')) return;
    event.stopPropagation();
    close();
  });
  const cards = use(HostChoiceFooterCardContext);
  const closeForList = useEffectEvent(close);
  // Told once per opening: the list's value is new on each of its renders,
  // and telling it again would dismiss a host card that is about to open.
  const tellOpened = useEffectEvent((shut: () => void) => cards?.opened(shut));
  const tellClosed = useEffectEvent((shut: () => void) => cards?.closed(shut));
  useEffect(() => {
    if (!open) return;
    const shut = (): void => closeForList();
    tellOpened(shut);
    // The list answers Escape for everything inside it, wherever focus is;
    // the card is the layer on top while it is shown.
    window.addEventListener("keydown", closeOnEscape, true);
    return () => {
      tellClosed(shut);
      window.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Details for ${row.label}`}
          ref={trigger}
          data-testid="host-switcher-new-sandbox-info"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse" || shown !== null) return;
            cancel();
            timer.current = window.setTimeout(
              () => setShown((current) => current ?? "hover"),
              HOVER_CARD_OPEN_DELAY_MS,
            );
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "mouse") return;
            cancel();
            setShown((current) => (current === "hover" ? null : current));
          }}
          onClick={(event) => {
            // The trigger's own toggle would close a card the hover opened.
            event.preventDefault();
            cancel();
            setShown((current) => (current === "pinned" ? null : "pinned"));
          }}
          onBlur={(event) => {
            if (
              event.relatedTarget instanceof Node &&
              panel.current?.contains(event.relatedTarget)
            )
              return;
            close();
          }}
        >
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={panel}
        side="right"
        align="start"
        className="w-[min(16rem,var(--radix-popover-content-available-width))]"
        aria-label={`Details for ${row.label}`}
        data-testid="host-switcher-new-sandbox-terms"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}
      >
        <h2 className="flex min-h-5 min-w-0 items-center gap-2 text-ui-sm font-semibold wrap-anywhere">
          <Box aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {row.label}
        </h2>
        {row.terms.length > 0 ? (
          <HostInfoFacts facts={row.terms} />
        ) : (
          <p className="border-t pt-2 text-ui-xs wrap-anywhere text-muted-foreground">
            {row.subLine}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
