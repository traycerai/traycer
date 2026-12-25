import {
  changedControlKeys,
  isControlValueChanged,
  readControlValue,
  revertControlValues,
  writeControlValue,
} from "@/components/layout-editor/inspector/region-control-io";
import {
  AREA_ROWS,
  type AreaRow,
} from "@/components/layout-editor/regions/area-rows";
import { TOOLBAR_STYLE_EXAMPLES } from "@/components/layout-editor/regions/composer-regions";
import { regionFacts } from "@/components/layout-editor/regions/region-facts";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import { revertOrderGroup } from "@/components/layout-editor/regions/region-position-rows";
import {
  orderedRows,
  outlivesGate,
  rowAvailabilityText,
  type LayoutFormContext,
  type OrderedRow,
} from "@/components/layout-editor/regions/row-availability";
import { regionRowChanged } from "@/components/layout-editor/regions/surface-diff";
import {
  looseSurfaceRegions,
  ORDER_GROUPS,
  PHONE_RAIL_INSTRUCTION,
  toolbarMembers,
} from "@/components/layout-editor/regions/surface-groups";
import { HOME_TAB_PHONE_HINT } from "@/components/layout-editor/regions/top-bar-regions";
import { setRegionShown } from "@/components/layout-editor/layout-gestures";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import {
  writeArrangement,
  writeArrangementField,
} from "@/lib/layout/arrangement-gestures";
import {
  BAR_REGION_IDS,
  DEFAULT_ARRANGEMENT,
  movedWithin,
  movePanelAmongPanels,
} from "@/lib/layout/layout-arrangement";
import {
  mobileFooterChanged,
  pinnedFieldOrderChanged,
  reorderedGroups,
} from "@/lib/layout/layout-diff";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import {
  regionValuesHidden,
  type RegionValueKey,
} from "@/lib/layout/layout-values";
import type { RegionId } from "@/lib/layout/region-id";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { Choice, Group, Note, Page, Row, Toggle } from "../../controls";
import { useSettings, type SettingsFrame } from "../../frame";
import { ReorderPage, Revert, type OrderedItem } from "../fields";
import {
  checkedFields,
  orderedFields,
  regionDetails,
  regionDisplay,
  regionName,
  revertRegion,
  styleControl,
  useLayoutForm,
  type DetailControl,
  type DetailRow,
} from "./form";
import { ProfilesPage } from "./profiles";

const words = APPEARANCE.definitions;

/** One area of the layout form, with the rows the phone layout draws. */
export function SurfaceSection({ surface }: { surface: SurfaceGroupId }) {
  const { snapshot, context } = useLayoutForm();
  if (surface === "statusBar")
    return <StatusBar snapshot={snapshot} context={context} />;
  const loose = looseSurfaceRegions(surface).filter((region) =>
    regionFacts(region).shellGate(context.shell),
  );
  const form = { snapshot, context };
  return (
    <Page>
      <AreaRows surface={surface} context={context} />
      <Regions regions={loose} {...form} />
      {surface === "sidebar" && <Panels {...form} />}
      {surface === "composer" && (
        <>
          <Dock {...form} />
          <Regions
            // The microphone follows this app's own dictation, which the
            // reference's shell gate cannot see.
            regions={[
              ...toolbarMembers("toolbarLeft", true, context),
              "model",
              "mic",
            ]}
            {...form}
          />
        </>
      )}
    </Page>
  );
}

interface Form {
  readonly snapshot: LayoutSnapshot;
  readonly context: LayoutFormContext;
}

/** Regions as rows; one with settings of its own is a card. */
function Regions({
  regions,
  snapshot,
  context,
}: Form & {
  regions: readonly RegionId[];
}) {
  const plain = regions.filter(
    (region) => regionDetails(region, context).length === 0,
  );
  const detailed = regions.filter((region) => !plain.includes(region));
  return (
    <>
      {plain.length > 0 && (
        <Group>
          {plain.map((region) => (
            <RegionRow
              key={region}
              region={region}
              label={regionName(region)}
              snapshot={snapshot}
              context={context}
            />
          ))}
        </Group>
      )}
      {detailed.map((region) => (
        <Group key={region} title={regionName(region)}>
          <RegionRow
            region={region}
            label="Show"
            snapshot={snapshot}
            context={context}
          />
          <Details region={region} context={context} gated={false} />
        </Group>
      ))}
    </>
  );
}

function RegionRow({
  region,
  label,
  snapshot,
  context,
}: Form & { region: RegionId; label: string }) {
  const facts = regionFacts(region);
  const availability = facts.availability(context);
  const display = regionDisplay(region, context.values);
  // A lock's reason can be the region's own hint.
  const detail = [
    ...new Set([
      region === "homeTab" ? HOME_TAB_PHONE_HINT : facts.hint,
      rowAvailabilityText(availability),
      display?.locked,
    ]),
  ]
    .filter(Boolean)
    .join(" ");
  const revert = regionRowChanged(snapshot, region) ? (
    <Revert label={facts.name} onPress={() => revertRegion(region)} />
  ) : null;
  if (display === null) {
    if (detail === "" && revert === null) return null;
    return (
      <Row label={facts.name} detail={detail}>
        {revert}
      </Row>
    );
  }
  return (
    <OptionRow
      label={label}
      menuTitle={`${facts.name} display`}
      detail={detail}
      options={display.options}
      value={display.value}
      disabled={availability.kind === "disabled" || display.locked !== null}
      onChange={display.choose}
      revert={revert}
    />
  );
}

function OptionRow({
  label,
  menuTitle,
  detail,
  options,
  value,
  disabled,
  onChange,
  revert,
}: {
  label: string;
  menuTitle: string;
  detail: string;
  options: readonly { readonly value: string; readonly label: string }[];
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
  revert: React.ReactNode;
}) {
  return (
    <Choice
      label={label}
      menuTitle={menuTitle}
      detail={detail}
      options={options.map((option) => option.value)}
      value={value}
      display={(next) =>
        options.find((option) => option.value === next)?.label ?? next
      }
      disabled={disabled}
      onChange={onChange}
      accessory={revert}
    />
  );
}

/** The settings under a region, off with a reason while it is hidden. */
function Details({
  region,
  context,
  gated,
}: {
  region: RegionId;
  context: LayoutFormContext;
  /** The whole area is turned off. */
  gated: boolean;
}) {
  const hidden = regionValuesHidden(context.values[region]);
  const name = regionName(region);
  return regionDetails(region, context).map((ordered) => {
    const off = (hidden || gated) && !outlivesGate(ordered.availability);
    return (
      <DetailView
        key={ordered.row.id}
        region={region}
        context={context}
        ordered={ordered}
        off={off}
        reason={off && hidden && !gated ? `Show ${name} to change this.` : null}
      />
    );
  });
}

function controlKeys(control: DetailControl): readonly RegionValueKey[] {
  switch (control.kind) {
    case "checks":
      return control.options.map((option) => option.key);
    case "profiles":
      return [];
    default:
      return [control.key];
  }
}

function DetailView({
  region,
  context,
  ordered: { row, availability },
  off,
  reason,
}: {
  region: RegionId;
  context: LayoutFormContext;
  ordered: OrderedRow<DetailRow>;
  off: boolean;
  reason: string | null;
}) {
  const { push } = useSettings();
  const { control } = row;
  const values = context.values[region];
  const disabled = off || availability.kind === "disabled";
  const detail = [row.description, reason ?? rowAvailabilityText(availability)]
    .filter(Boolean)
    .join(" ");
  const keys = controlKeys(control);
  const revert = keys.some((key) => isControlValueChanged(region, key)) ? (
    <Revert
      label={row.label}
      onPress={() => revertControlValues(region, keys)}
    />
  ) : null;
  switch (control.kind) {
    case "switch":
      return (
        <Toggle
          label={row.label}
          detail={detail}
          disabled={disabled}
          value={readControlValue(values, control.key) === true}
          onChange={(next) => writeControlValue(region, control.key, next)}
          accessory={revert}
        />
      );
    case "options":
      return (
        <OptionRow
          label={row.label}
          menuTitle={row.label}
          detail={detail}
          options={control.options}
          value={String(readControlValue(values, control.key))}
          disabled={disabled}
          onChange={(next) => writeControlValue(region, control.key, next)}
          revert={revert}
        />
      );
    case "checks":
      return (
        <>
          <Row label={row.label} detail={detail} disabled={disabled}>
            {revert}
          </Row>
          {control.options.map((option) => (
            <Toggle
              key={option.key}
              label={option.label}
              disabled={disabled}
              value={readControlValue(values, option.key) === true}
              onChange={(next) => writeControlValue(region, option.key, next)}
            />
          ))}
        </>
      );
    case "fields": {
      const checked = checkedFields(readControlValue(values, control.key));
      return (
        <Row
          label={row.label}
          detail={detail}
          disabled={disabled}
          value={`${checked.length} of ${control.options.length}`}
          onPress={() =>
            push({
              title: row.label,
              body: (
                <FieldsPage
                  region={region}
                  valueKey={control.key}
                  options={control.options}
                  description={row.description}
                />
              ),
            })
          }
        />
      );
    }
    case "profiles":
      return (
        <Row
          label={row.label}
          disabled={disabled}
          onPress={() => push({ title: row.label, body: <ProfilesPage /> })}
        />
      );
  }
}

/** Which rows the pinned breakdown has, and their order. One always stays. */
function FieldsPage({
  region,
  valueKey,
  options,
  description,
}: {
  region: RegionId;
  valueKey: RegionValueKey;
  options: readonly { readonly value: string; readonly label: string }[];
  description: string | null;
}) {
  const { push } = useSettings();
  const {
    context: { values, arrangement },
  } = useLayoutForm();
  const checked = checkedFields(readControlValue(values[region], valueKey));
  const fields = orderedFields(options, arrangement);
  const changed =
    isControlValueChanged(region, valueKey) ||
    pinnedFieldOrderChanged(arrangement, DEFAULT_ARRANGEMENT);
  return (
    <Page>
      <Group footer={description}>
        {fields.map(({ value, label }) => (
          <Toggle
            key={value}
            label={label}
            value={checked.includes(value)}
            disabled={checked.length <= 1 && checked.includes(value)}
            onChange={(on) => {
              const next = options
                .map((option) => option.value)
                .filter((entry) =>
                  entry === value ? on : checked.includes(entry),
                );
              if (next.length > 0) writeControlValue(region, valueKey, next);
            }}
          />
        ))}
      </Group>
      <Group>
        <ReorderRow
          push={push}
          items={fields.map(({ value, label }) => ({ id: value, label }))}
          onMove={(id, toIndex) => {
            const held = useLayoutStore.getState().arrangement;
            const from = held.pinnedContextFieldOrder.findIndex(
              (field) => field === id,
            );
            if (from >= 0)
              writeArrangementField(
                "pinnedContextFieldOrder",
                movedWithin(held.pinnedContextFieldOrder, from, toIndex),
              );
          }}
        />
        {changed && (
          <Row
            label="Revert"
            symbol="arrow.uturn.backward"
            chevron={false}
            onPress={() => {
              const keys = changedControlKeys(region, [valueKey]);
              useLayoutEditorStore.getState().recordGesture(() => {
                const store = useLayoutStore.getState();
                if (keys.length > 0) store.clearRegionValues(region, keys);
                store.setArrangement({
                  ...store.arrangement,
                  pinnedContextFieldOrder:
                    DEFAULT_ARRANGEMENT.pinnedContextFieldOrder,
                });
              });
            }}
          />
        )}
      </Group>
    </Page>
  );
}

function ReorderRow({
  push,
  items,
  onMove,
}: {
  push: SettingsFrame["push"];
  items: readonly OrderedItem[];
  onMove: (id: string, toIndex: number) => void;
}) {
  return (
    <Row
      label="Reorder"
      symbol="arrow.up.arrow.down"
      onPress={() =>
        push({
          title: "Reorder",
          body: <ReorderPage items={items} onMove={onMove} />,
        })
      }
    />
  );
}

/** The task panel's tabs. One turned off is listed under More. */
function Panels({ snapshot, context }: Form) {
  const { push } = useSettings();
  const { arrangement } = context;
  const panels = arrangement.rail.flatMap((entry) =>
    entry.kind === "panel" ? [entry.id] : [],
  );
  return (
    <Group title={ORDER_GROUPS.rail.label} footer={PHONE_RAIL_INSTRUCTION}>
      {panels.map((region) => (
        <RegionRow
          key={region}
          region={region}
          label={regionName(region)}
          snapshot={snapshot}
          context={context}
        />
      ))}
      <ReorderRow
        push={push}
        items={panels.map((id) => ({ id, label: regionName(id) }))}
        onMove={(id, toIndex) =>
          writeArrangement(
            movePanelAmongPanels(
              useLayoutStore.getState().arrangement,
              id,
              toIndex,
            ),
          )
        }
      />
      <RevertOrder group="rail" context={context} />
    </Group>
  );
}

/** The rows and chips above the message box. */
function Dock({ snapshot, context }: Form) {
  const { push } = useSettings();
  const { dock } = context.arrangement;
  return (
    <Group title={ORDER_GROUPS.dock.label} footer={ORDER_GROUPS.dock.note}>
      {dock.map((region) => (
        <RegionRow
          key={region}
          region={region}
          label={regionName(region)}
          snapshot={snapshot}
          context={context}
        />
      ))}
      <ReorderRow
        push={push}
        items={dock.map((id) => ({ id, label: regionName(id) }))}
        onMove={(id, toIndex) => {
          const held = useLayoutStore.getState().arrangement;
          const from = held.dock.findIndex((region) => region === id);
          if (from >= 0)
            writeArrangementField(
              "dock",
              movedWithin(held.dock, from, toIndex),
            );
        }}
      />
      <RevertOrder group="dock" context={context} />
    </Group>
  );
}

function RevertOrder({
  group,
  context: { arrangement },
}: {
  group: "rail" | "dock";
  context: LayoutFormContext;
}) {
  if (!reorderedGroups(arrangement).includes(group)) return null;
  return (
    <Row
      label="Revert order"
      symbol="arrow.uturn.backward"
      chevron={false}
      onPress={() => writeArrangement(revertOrderGroup(arrangement, group))}
    />
  );
}

/** The two readings. Off, the phone draws them as icons in the header. */
function StatusBar({ snapshot, context }: Form) {
  const { mobileFooter } = context.arrangement;
  return (
    <Page>
      <AreaRows surface="statusBar" context={context} />
      {!mobileFooter && (
        <Note>
          Turn on Status bar on small screens to use these. Show still decides
          the header icons.
        </Note>
      )}
      {BAR_REGION_IDS.map((region) => {
        const name = regionName(region);
        return (
          <Group key={region} title={name}>
            <Toggle
              label="Show"
              value={!regionValuesHidden(context.values[region])}
              onChange={(next) => setRegionShown(region, next)}
              accessory={
                regionRowChanged(snapshot, region) ? (
                  <Revert label={name} onPress={() => revertRegion(region)} />
                ) : null
              }
            />
            <Details region={region} context={context} gated={!mobileFooter} />
          </Group>
        );
      })}
    </Page>
  );
}

/** The rows that belong to an area rather than to one of its regions. */
function AreaRows({
  surface,
  context,
}: {
  surface: SurfaceGroupId;
  context: LayoutFormContext;
}) {
  const rows = orderedRows(
    AREA_ROWS.filter((row) => row.surface === surface),
    context,
  );
  if (rows.length === 0) return null;
  return (
    <Group>
      {rows.map(({ row }) => (
        <AreaRowView key={row.id} id={row.id} context={context} />
      ))}
    </Group>
  );
}

function AreaRowView({
  id,
  context: { values, arrangement },
}: {
  id: AreaRow["id"];
  context: LayoutFormContext;
}) {
  switch (id) {
    case "toolbarStyle": {
      const row = words.toolbarStyle;
      const control = styleControl("toolbarStyle", TOOLBAR_STYLE_EXAMPLES);
      return (
        <OptionRow
          label={row.label}
          menuTitle={row.label}
          detail={row.description ?? ""}
          options={control.kind === "options" ? control.options : []}
          value={values.model.toolbarStyle}
          disabled={false}
          onChange={(next) => writeControlValue("model", "toolbarStyle", next)}
          revert={
            isControlValueChanged("model", "toolbarStyle") ? (
              <Revert
                label={row.label}
                onPress={() => revertControlValues("model", ["toolbarStyle"])}
              />
            ) : null
          }
        />
      );
    }
    case "mobileFooter": {
      const row = words.mobileFooter;
      return (
        <Toggle
          label={row.label}
          detail={row.description ?? undefined}
          anchor={row.anchor}
          value={arrangement.mobileFooter}
          onChange={(next) => writeArrangementField("mobileFooter", next)}
          accessory={
            mobileFooterChanged(arrangement) ? (
              <Revert
                label={row.label}
                onPress={() =>
                  writeArrangementField(
                    "mobileFooter",
                    DEFAULT_ARRANGEMENT.mobileFooter,
                  )
                }
              />
            ) : null
          }
        />
      );
    }
    // The desktop layout's rows: their own rule leaves them out on a phone.
    default:
      return null;
  }
}
