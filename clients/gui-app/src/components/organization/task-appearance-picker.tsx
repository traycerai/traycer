import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GroupFollowNote } from "@/components/layout/tabs/group-follow-note";
import { TabColorPicker } from "@/components/layout/tabs/tab-appearance-menu";
import {
  useOrganizationTasks,
  useOrganizationView,
  useTaskOrganization,
  type AppearanceAction,
} from "@/hooks/organization/organization-context";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWritePress, type WritePress } from "@/hooks/use-write-press";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { effectiveTabColor } from "@/stores/tabs/tab-groups";

/**
 * The host keeps personal icon and color independent, including while grouped:
 * a grouped task's own color stays stored and untouched, and what it draws is
 * its group's, so the swatches show that, disabled.
 */
export function TaskAppearancePicker({ taskId }: { readonly taskId: string }) {
  const organization = useOrganizationTasks([taskId]);
  const appearance = useOrganizationView(
    (view) => view?.appearances.find((a) => a.taskId === taskId),
    Object.is,
  );
  const group = useTaskOrganization(taskId, undefined)?.group ?? null;
  const [draftIcon, setDraftIcon] = useState<string | null>(null);
  // Each edit takes its sign-in when it is made.
  const press = useWritePress();
  const colorDraft = useCustomColorDraft(
    organization?.editAppearance,
    taskId,
    press,
  );
  const saveIconMutation = usePressCapturedMutation<
    void,
    Error,
    string,
    WritePress
  >(press, {
    mutationKey: organizationKeys.workflow("save-icon"),
    mutationFn: async (submitted, write) => {
      if (!organization) return;
      await organization.editAppearance(
        { kind: "appearance", taskId, icon: submitted.trim() || null },
        write,
      );
      setDraftIcon((current) => (current === submitted ? null : current));
    },
  });
  const savingIcon = saveIconMutation.isPending;
  // The submenu's trigger refuses to OPEN while edits cannot be sent, which
  // does nothing for a picker already open when support drops - Radix keeps
  // an open submenu mounted on its own. Every control that mutates is gated
  // here instead, where the edit actually leaves.
  const canEdit = organization?.supported === true;
  // One name for "an edit made here can actually land": the account takes
  // commands, and there is a row to edit. Every control below reads it, so
  // they cannot drift apart.
  const editable = canEdit && appearance !== undefined;
  const id = useId();
  const icon = draftIcon ?? appearance?.icon ?? "";
  const reset = resetActionOf(appearance, taskId, group !== null);

  function saveIcon() {
    if (!organization || !editable || savingIcon) return;
    if (draftIcon === null) return;
    saveIconMutation.mutate(draftIcon);
  }

  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label="Appearance controls"
      onKeyDown={(event) => {
        if (event.key !== "Escape") event.stopPropagation();
      }}
    >
      <form
        className="space-y-3"
        aria-label="Task appearance"
        onSubmit={(event) => {
          event.preventDefault();
          saveIcon();
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor={id}>Icon</Label>
          <Input
            id={id}
            size="sm"
            placeholder="Emoji or initials"
            maxLength={32}
            disabled={!editable}
            readOnly={savingIcon}
            value={icon}
            onChange={(event) => setDraftIcon(event.target.value)}
            onBlur={saveIcon}
          />
        </div>
        <TaskColorField
          draft={colorDraft}
          group={group}
          color={appearance?.color ?? null}
          editable={editable}
        />
        {reset === null ? null : (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!canEdit}
            onClick={() => {
              colorDraft.discard();
              void organization
                ?.editAppearance(reset, press())
                .then(() => setDraftIcon(null))
                .catch(() => undefined);
            }}
          >
            Reset
          </Button>
        )}
      </form>
    </div>
  );
}

interface CustomColorDraft {
  readonly color: string | null;
  readonly preview: (color: string) => void;
  readonly save: (color: string | null) => void;
  readonly discard: () => void;
}

/**
 * A custom color the native picker is passing over is drawn on its swatch
 * only, and saved once: when the picker commits it, or when this control
 * closes with it still unsaved. An explicit choice made meanwhile (a swatch,
 * Default, Reset) replaces it, so closing then saves nothing. One saved on
 * close goes out on the sign-in it was picked on.
 */
function useCustomColorDraft(
  editAppearance:
    | ((action: AppearanceAction, press: WritePress) => Promise<void>)
    | undefined,
  taskId: string,
  press: () => WritePress,
): CustomColorDraft {
  const [color, setColor] = useState<string | null>(null);
  const unsaved = useRef<{
    readonly color: string;
    readonly press: WritePress;
  } | null>(null);
  useEffect(
    () => () => {
      const pending = unsaved.current;
      if (pending === null) return;
      unsaved.current = null;
      void editAppearance?.(
        { kind: "appearance", taskId, color: pending.color },
        pending.press,
      ).catch(() => undefined);
    },
    [editAppearance, taskId],
  );
  function discard() {
    unsaved.current = null;
    setColor(null);
  }
  return {
    color,
    preview: (next) => {
      unsaved.current = { color: next, press: press() };
      setColor(next);
    },
    save: (next) => {
      discard();
      void editAppearance?.(
        { kind: "appearance", taskId, color: next },
        press(),
      ).catch(() => undefined);
    },
    discard,
  };
}

function TaskColorField(props: {
  readonly draft: CustomColorDraft;
  readonly group: { readonly name: string; readonly color: string } | null;
  readonly color: string | null;
  readonly editable: boolean;
}) {
  const { draft, group } = props;
  return (
    <div className="space-y-1.5">
      <Label>Color</Label>
      <fieldset
        disabled={!props.editable || group !== null}
        className="flex flex-wrap items-center gap-1"
      >
        <TabColorPicker
          menu={false}
          onDefault={() => draft.save(null)}
          color={effectiveTabColor(group, draft.color ?? props.color)}
          onChange={draft.save}
          onCustomPreview={draft.preview}
        />
      </fieldset>
      {group === null ? null : <GroupFollowNote name={group.name} />}
    </div>
  );
}

/**
 * What Reset clears, or `null` when there is nothing to reset. A grouped task's
 * own color is not shown or editable, so it is left stored.
 */
function resetActionOf(
  appearance:
    | { readonly color: string | null; readonly icon: string | null }
    | undefined,
  taskId: string,
  grouped: boolean,
): AppearanceAction | null {
  const color = !grouped && Boolean(appearance?.color);
  const icon = Boolean(appearance?.icon);
  if (!color && !icon) return null;
  return grouped
    ? { kind: "appearance", taskId, icon: null }
    : { kind: "appearance", taskId, color: null, icon: null };
}
