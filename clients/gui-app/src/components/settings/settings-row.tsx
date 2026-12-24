import { useId, type ReactNode } from "react";
import { RevertButton } from "@/components/ui/revert-button";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { SettingsRowDescriptionContext } from "@/components/settings/settings-row-description";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

interface SettingsRowProps {
  /**
   * Everything the row says about itself — label, static description and the
   * settings-search anchor — comes from its definition, the same value the
   * search index reads, so a row cannot exist without being indexed or folded
   * into one that is (see `lib/settings-search/settings-definitions.ts`).
   */
  readonly row: SettingsRowDefinition;
  /**
   * Live copy shown INSTEAD of the definition's static description, in the
   * same described-by region. Selected by `!== undefined`: omitted (or
   * `undefined`) shows the static description, anything else replaces it — and
   * `null`, `false` or `""` replace it with nothing, which is a deliberate
   * suppression.
   */
  readonly status?: ReactNode;
  /**
   * A live badge beside the definition's static label — the label-line twin of
   * `status`. The row renders it after `row.label`, in the same label element,
   * behind its own " · " separator ("Light theme · Active"). Selected by
   * `!== undefined` like `status`; `null`, `false` or `""` render the bare
   * label. The definition's `label` stays the searchable copy.
   */
  readonly labelStatus?: ReactNode;
  hint?: ReactNode;
  readonly control: ReactNode;
  /**
   * Whether the control should SPAN the line it wrapped onto below `md`,
   * instead of keeping the width it has beside the label. For a control whose
   * content wants the room - a field, a picker with a name in it - and not for
   * a button, which would only stretch. Inert from `md` up, where the control
   * has not wrapped.
   *
   * The row declares it because the row owns the flex item: the control itself
   * is one level down, where a percentage width has nothing definite to
   * resolve against (see `SETTINGS_ROW_STACK.controlLine`).
   */
  readonly controlSpansLine?: boolean;
  /**
   * Options the row's control governs, drawn on a line of their own under the
   * label and the control, across the row's full width. Selected by
   * `!== undefined` like `status`; `null` or `false` draw nothing, which is
   * how a row hides its options while its switch is off.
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
}

export function SettingsRow(props: SettingsRowProps) {
  const { row, status, labelStatus, hint, control, controlSpansLine } = props;
  const { details, onRevert, wideControl } = props;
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
      className={cn(
        "flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-border/40 last:border-b-0",
        SETTINGS_ROW_STACK.container,
        compact ? "px-4 py-2.5" : "px-5 py-4",
      )}
    >
      <div
        className={cn(
          "flex-1 space-y-1",
          wideControl === true ? "min-w-[40%]" : "min-w-[50%]",
          SETTINGS_ROW_STACK.label,
        )}
      >
        <SettingsRowName
          label={row.label}
          labelStatus={labelStatus}
          onRevert={onRevert}
        />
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

/** The label line: the name with its live badge, then the arrow, if any. */
function SettingsRowName(props: {
  readonly label: string;
  readonly labelStatus: ReactNode;
  readonly onRevert: (() => void) | undefined;
}): ReactNode {
  const { label, labelStatus, onRevert } = props;
  const name = (
    <>
      {label}
      {rendersContent(labelStatus) ? (
        <>
          {" · "}
          {labelStatus}
        </>
      ) : null}
    </>
  );
  return (
    <div className="font-medium break-words text-foreground">
      {onRevert === undefined ? (
        name
      ) : (
        <>
          {/* The name keeps the arrow's room on its last line, and the arrow
            takes no width of its own: so it follows the last word, and no line
            starts with it. As tall as a line, so it makes none taller. */}
          <span className="pr-7">{name}</span>
          <span className="-ml-6 inline-flex h-lh items-center align-top">
            <RevertButton onRevert={onRevert} label={`Revert ${label}`} />
          </span>
        </>
      )}
    </div>
  );
}

/** Whether a node draws anything — `null`, booleans and `""` draw nothing. */
function rendersContent(node: ReactNode): boolean {
  return (
    node !== null &&
    node !== undefined &&
    typeof node !== "boolean" &&
    node !== ""
  );
}
