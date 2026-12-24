import type { ReactNode, Ref } from "react";
import type { LucideIcon } from "lucide-react";
import { Tabs as TabsPrimitive } from "radix-ui";
import {
  SettingsDetailHeader,
  SettingsMasterDetail,
  SettingsMasterSelect,
} from "@/components/settings/settings-master-detail";
import { SETTINGS_AREA_BODY_PROPS } from "@/components/settings/settings-master-detail-area";
import { settingsRailRowClassName } from "@/components/settings/settings-rail-row";

export interface MasterDetailSection<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly icon: LucideIcon;
  /** The one line under the section's name, above its rows. */
  readonly description: string;
  /** Something in the section differs from its baseline: the item's dot. */
  readonly changed: boolean;
}

/**
 * A settings page that shows one of its sections at a time, in the
 * master-detail layout Settings ▸ Providers uses: a rail of sections beside
 * the open one from `md` up, a select above it below `md`.
 *
 * The sections are a vertical tab list, so the arrow keys walk them. Every
 * section stays mounted, hidden while another is open (`forceMount` makes
 * Radix drop its own `hidden`, so it is passed here): a landing opens its
 * section and then looks for its row, and Radix would mount an opened
 * section's children a commit after the pick, with nothing to run the search
 * for the row again.
 */
export function MasterDetailSections<Id extends string>({
  ref,
  listLabel,
  selectLabel,
  sections,
  open,
  onPick,
  renderBody,
}: {
  /** Around the list and every section, for `useSettingsAreaStartsAtTop`. */
  readonly ref: Ref<HTMLDivElement>;
  /** The list's name, "Layout areas". */
  readonly listLabel: string;
  /** The select's name, "Layout area". */
  readonly selectLabel: string;
  readonly sections: ReadonlyArray<MasterDetailSection<Id>>;
  readonly open: Id;
  /** A section picked by hand, in the list or the select. */
  readonly onPick: (id: Id) => void;
  readonly renderBody: (id: Id) => ReactNode;
}): ReactNode {
  return (
    <TabsPrimitive.Root
      ref={ref}
      value={open}
      onValueChange={(value) => {
        const next = sections.find((section) => section.id === value);
        if (next !== undefined) onPick(next.id);
      }}
      orientation="vertical"
      className="flex flex-col md:h-full md:min-h-0"
    >
      <SettingsMasterDetail
        phoneDetailHidden={false}
        railLabel={listLabel}
        mobileSelect={
          <SettingsMasterSelect
            label={selectLabel}
            value={open}
            options={sections.map((section) => ({
              value: section.id,
              label: section.label,
              icon: <section.icon className="size-4 shrink-0" />,
              trailing: section.changed ? <ChangedDot /> : null,
            }))}
            onSelect={onPick}
          />
        }
        rail={
          <TabsPrimitive.List
            aria-label={listLabel}
            // Shrinks and scrolls in a short pane, as Providers' list does, so
            // the last sections are never clipped by the card.
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2"
          >
            {sections.map((section) => (
              <TabsPrimitive.Trigger
                key={section.id}
                value={section.id}
                className={settingsRailRowClassName(open === section.id)}
              >
                <section.icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{section.label}</span>
                {section.changed ? <ChangedDot /> : null}
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
        }
      >
        {sections.map((section) => (
          <TabsPrimitive.Content
            key={section.id}
            value={section.id}
            forceMount
            hidden={open !== section.id}
            // Named by its section rather than by the rail's trigger, which a
            // phone does not draw.
            aria-labelledby={undefined}
            aria-label={section.label}
            className="flex flex-1 flex-col outline-none md:min-h-0"
          >
            <div className="border-b border-border/60 pb-4">
              <SettingsDetailHeader
                title={section.label}
                badge={null}
                description={section.description}
                footer={null}
                action={null}
              />
            </div>
            {/* From `md` up the scroll owner, so the rail and the section's
              header stay put: nothing passes UNDER them, so neither needs an
              opaque fill over the card's translucent surface. A container too:
              rows lay themselves out by the width of this pane, not of the
              window. */}
            <div
              {...SETTINGS_AREA_BODY_PROPS}
              className="@container -mx-5 flex flex-col gap-4 px-5 pt-4 pb-5 md:min-h-0 md:flex-1 md:overflow-y-auto"
            >
              {renderBody(section.id)}
            </div>
          </TabsPrimitive.Content>
        ))}
      </SettingsMasterDetail>
    </TabsPrimitive.Root>
  );
}

/** The same dot a changed row draws, said in words for a screen reader. */
function ChangedDot(): ReactNode {
  return (
    <>
      <span
        aria-hidden
        data-testid="area-changed-dot"
        className="size-1.5 shrink-0 rounded-full bg-info"
      />
      <span className="sr-only">, changed</span>
    </>
  );
}
