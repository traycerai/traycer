import { useId, type ReactNode } from "react";
import { RevertButton } from "@/components/ui/revert-button";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { SettingsRowDescriptionContext } from "@/components/settings/settings-row-description";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

interface SettingsRowProps {
  /**
   * Share the label, description and anchor with the search index so each row
   * is indexed or grouped under an indexed entry.
   */
  readonly row: SettingsRowDefinition;
  readonly icon?: ReactNode;
  /**
   * Undefined keeps the static description. Other values replace it in the same
   * described-by region, with null, false or an empty string suppressing it.
   */
  readonly status?: ReactNode;
  hint?: ReactNode;
  readonly control: ReactNode;
  /**
   * Below `md`, let a field or picker span its wrapped line. The row owns the
   * flex item that resolves the width (see `SETTINGS_ROW_STACK.controlLine`).
   */
  readonly controlSpansLine?: boolean;
  /**
   * Full-width options below the row. Pass null or false to hide them when the
   * switch is off.
   */
  readonly details?: ReactNode;
  /**
   * Puts the setting back to what the app ships, by an arrow right after the
   * name. Passed only while it differs: `undefined` draws no arrow.
   */
  readonly onRevert?: (() => void) | undefined;
  /**
   * A lower floor under the label, for two controls that share the row's one
   * line. Below `md` every row has the same floor (`SETTINGS_ROW_STACK`).
   */
  readonly wideControl?: boolean | undefined;
  /** A short note right after the name, e.g. that one host overrides the row. */
  readonly labelStatus?: ReactNode;
  /** Indents a row whose setting only matters under the row above it. */
  readonly nested?: boolean | undefined;
  readonly dataTestId?: string | undefined;
}

export function SettingsRow(props: SettingsRowProps) {
  const { row, status, hint, control, controlSpansLine } = props;
  const { details, onRevert, wideControl, labelStatus, nested } = props;
  const compact = useSettingsDensity() === "compact";
  const descriptionId = useId();
  const showsStatus = status !== undefined;
  const described = showsStatus
    ? rendersContent(status)
    : rendersContent(row.description);
  const descriptionClassName =
    "max-w-[72ch] break-words text-pretty text-ui-sm text-muted-foreground";
  return (
    <div
      data-settings-anchor={row.anchor ?? undefined}
      data-settings-row
      data-testid={props.dataTestId}
      className={cn(
        "flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-border/40 last:border-b-0",
        SETTINGS_ROW_STACK.container,
        rowPadding(compact, nested === true),
      )}
    >
      <div
        className={cn(
          "flex-1 space-y-1",
          wideControl === true ? "min-w-[40%]" : "min-w-[50%]",
          SETTINGS_ROW_STACK.label,
        )}
      >
        {props.icon === undefined ? (
          <SettingsRowName
            label={row.label}
            labelStatus={labelStatus}
            onRevert={onRevert}
          />
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            {props.icon}
            <SettingsRowName
              label={row.label}
              labelStatus={labelStatus}
              onRevert={onRevert}
            />
          </div>
        )}
        {described && showsStatus ? (
          // A `div`, not a `p`: a status is arbitrary content.
          <div id={descriptionId} className={descriptionClassName}>
            {status}
          </div>
        ) : null}
        {described && !showsStatus ? (
          <p id={descriptionId} className={descriptionClassName}>
            {row.description}
          </p>
        ) : null}
        {hint ? (
          <p className="text-ui-sm font-medium text-warning-foreground">
            {hint}
          </p>
        ) : null}
      </div>
      <div
        className={cn(
          // No control is wider than the row. `:where` gives the rule no weight
          // of its own, so a control that sets a smaller limit keeps it.
          "ml-auto flex max-w-full shrink-0 justify-end [:where(&>*)]:max-w-full",
          SETTINGS_ROW_STACK.control,
          controlSpansLine === true && SETTINGS_ROW_STACK.controlLine,
        )}
      >
        <SettingsRowDescriptionContext.Provider
          value={described ? descriptionId : undefined}
        >
          {control}
        </SettingsRowDescriptionContext.Provider>
      </div>
      {details !== undefined && rendersContent(details) ? (
        <div className="basis-full">{details}</div>
      ) : null}
    </div>
  );
}

function rowPadding(compact: boolean, nested: boolean): string {
  if (compact) return nested ? "py-2.5 pr-4 pl-9" : "px-4 py-2.5";
  return nested ? "py-4 pr-5 pl-10" : "px-5 py-4";
}

function SettingsRowName(props: {
  readonly label: string;
  readonly labelStatus: ReactNode;
  readonly onRevert: (() => void) | undefined;
}): ReactNode {
  const { label, labelStatus, onRevert } = props;
  return (
    <div className="font-medium break-words text-foreground">
      {onRevert === undefined ? (
        label
      ) : (
        <>
          {/* The name keeps the arrow's room on its last line, and the arrow
            takes no width of its own: so it follows the last word, and no line
            starts with it. As tall as a line, so it makes none taller. */}
          <span className="pr-7">{label}</span>
          <span className="-ml-6 inline-flex h-lh items-center align-top">
            <RevertButton onRevert={onRevert} label={`Revert ${label}`} />
          </span>
        </>
      )}
      {rendersContent(labelStatus) ? (
        <span className="ml-2 inline-flex align-middle">{labelStatus}</span>
      ) : null}
    </div>
  );
}

function rendersContent(node: ReactNode): boolean {
  return (
    node !== null &&
    node !== undefined &&
    typeof node !== "boolean" &&
    node !== ""
  );
}
