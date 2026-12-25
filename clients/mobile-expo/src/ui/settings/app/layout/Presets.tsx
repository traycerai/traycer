import { useEffect } from "react";
import {
  arrangementChangeLine,
  panelChangeLines,
  styleChangeLines,
  type LayoutChangeLine,
} from "@/components/layout-editor/inspector/layout-change-lines";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import {
  layoutChanges,
  layoutModified,
  resetLayout,
  resetWouldChange,
  revertLayoutChange,
} from "@/lib/layout/layout-diff";
import {
  effectiveLayoutValues,
  LAYOUT_PRESET_IDS,
  PRESET_LABELS,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  getLayoutSnapshot,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { toast } from "../../../parts";
import { confirmDestructive, Group, Note, Page, Row } from "../../controls";
import { useSettings } from "../../frame";
import { Revert } from "../fields";
import { PresetPicture } from "./PresetPicture";

const captions: Readonly<Record<LayoutPresetId, string>> = {
  default: "Full rows, standard readings.",
  compact: "Chips, fewer readings.",
  detailed: "Every reading shown.",
};

function write(change: () => void) {
  useLayoutEditorStore.getState().recordGesture(change);
}

function sameValues(left: LayoutSnapshot, right: LayoutSnapshot): boolean {
  return (
    left.basePreset === right.basePreset &&
    JSON.stringify(left.overrides) === JSON.stringify(right.overrides)
  );
}

function applyPreset(preset: LayoutPresetId) {
  const before = getLayoutSnapshot();
  write(() => useLayoutStore.getState().applyPreset(preset));
  const applied = getLayoutSnapshot();
  if (sameValues(before, applied)) return;
  toast({
    message: `${PRESET_LABELS[preset]} applied. Placement, order and panels kept.`,
    action: {
      label: "Undo",
      onPress: () => {
        // A value changed since the preset was applied is not this undo's.
        if (!sameValues(getLayoutSnapshot(), applied)) return;
        write(() =>
          useLayoutStore.getState().replaceAll({
            ...getLayoutSnapshot(),
            basePreset: before.basePreset,
            overrides: before.overrides,
          }),
        );
      },
    },
  });
}

export function PresetsSection() {
  const { push } = useSettings();
  const snapshot = useLayoutSnapshot();
  const { arrangement, panels } = layoutChanges(snapshot);
  const kept = arrangement.length + panels.length;
  const modified = layoutModified(snapshot);
  const reset = APPEARANCE.definitions.resetLayoutAction;
  return (
    <Page>
      <Group
        anchor={APPEARANCE.definitions.presets.anchor}
        footer="Replaces display and style choices. Keeps your panels and where they sit."
      >
        {LAYOUT_PRESET_IDS.map((preset) => (
          <Row
            key={preset}
            label={PRESET_LABELS[preset]}
            detail={captions[preset]}
            checked={snapshot.basePreset === preset}
            chevron={false}
            onPress={() => applyPreset(preset)}
          >
            <PresetPicture preset={preset} />
          </Row>
        ))}
      </Group>
      {(modified || kept > 0) && (
        <Group
          footer={
            kept > 0 ? `Presets keep ${kept} of your changes.` : undefined
          }
        >
          <Row
            label="View changes"
            value={
              modified
                ? `${PRESET_LABELS[snapshot.basePreset]} · Modified`
                : PRESET_LABELS[snapshot.basePreset]
            }
            onPress={() => push({ title: "Changes", body: <ChangesPage /> })}
          />
        </Group>
      )}
      <Group footer={reset.description}>
        <Row
          label="Reset layout…"
          destructive
          disabled={!resetWouldChange(snapshot)}
          onPress={() =>
            confirmDestructive({
              title: "Reset layout?",
              message:
                "Where things sit and how much shows goes back to how the app shipped, including panel order, stacks, dividers, provider choices and the pinned breakdown. Themes and fonts stay.",
              action: "Reset layout",
              onConfirm: () =>
                write(() =>
                  useLayoutStore
                    .getState()
                    .replaceAll(resetLayout(getLayoutSnapshot())),
                ),
            })
          }
        />
      </Group>
    </Page>
  );
}

function ChangesPage() {
  const { back } = useSettings();
  const snapshot = useLayoutSnapshot();
  const changes = layoutChanges(snapshot);
  const values = effectiveLayoutValues(snapshot.basePreset, snapshot.overrides);
  const styles = styleChangeLines(changes.styles, snapshot, values);
  const arrangement = [
    ...panelChangeLines(changes.panels, values),
    ...changes.arrangement.map(arrangementChangeLine),
  ];
  const empty = styles.length + arrangement.length === 0;
  useEffect(() => {
    if (empty) back();
  }, [empty, back]);
  return (
    <Page>
      {empty && <Note>Nothing differs from the preset.</Note>}
      <Changes title="Styles" lines={styles} />
      <Changes title="Arrangement" lines={arrangement} />
    </Page>
  );
}

function Changes({
  title,
  lines,
}: {
  title: string;
  lines: readonly LayoutChangeLine[];
}) {
  if (lines.length === 0) return null;
  return (
    <Group title={title}>
      {lines.map((line) => (
        <Row
          key={line.key}
          label={line.label}
          detail={line.baseline}
          value={line.current}
        >
          <Revert
            label={line.label}
            onPress={() =>
              write(() =>
                useLayoutStore
                  .getState()
                  .replaceAll(
                    line.changes.reduce(
                      revertLayoutChange,
                      getLayoutSnapshot(),
                    ),
                  ),
              )
            }
          />
        </Row>
      ))}
    </Group>
  );
}
