import { useId, type ReactNode, type Ref } from "react";
import type { LucideIcon } from "lucide-react";
import { Tabs as TabsPrimitive } from "radix-ui";
import {
  SettingsDetailHeader,
  SettingsMasterDetail,
  SettingsMasterItem,
  SettingsMasterSelect,
} from "@/components/settings/settings-master-detail";
import { SETTINGS_AREA_BODY_PROPS } from "@/components/settings/settings-master-detail-area";
import { settingsRailRowClassName } from "@/components/settings/settings-rail-row";

interface MasterDetailSection<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly icon: LucideIcon;
  /** What is inside, in a few words under the label in the list. */
  readonly detail: string;
  /** The one line under the section's name, above its rows. */
  readonly description: string;
  /** Something in the section differs from its baseline: the item's dot. */
  readonly changed: boolean;
}

/**
 * Vertical tabs support arrow keys. Below `md` or in a narrow card, a select
 * replaces the rail.
 * A Layout landing can look for its row as soon as the section opens.
 * Radix would mount the children a commit later, which by itself would not
 * rerun the lookup. `forceMount` keeps them mounted but drops Radix's
 * `hidden`, so set it explicitly.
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
  readonly listLabel: string;
  readonly selectLabel: string;
  readonly sections: ReadonlyArray<MasterDetailSection<Id>>;
  readonly open: Id;
  /** A section picked by hand, in the list or the select. */
  readonly onPick: (id: Id) => void;
  readonly renderBody: (id: Id) => ReactNode;
}): ReactNode {
  const listId = useId();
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
        railSize="lines"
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
              detail: section.detail,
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
            {sections.map((section) => {
              const detailId = `${listId}-${section.id}-detail`;
              return (
                <TabsPrimitive.Trigger
                  key={section.id}
                  value={section.id}
                  // In words, not from its contents: a browser reads the line
                  // under the name into it, and a space before the comma.
                  aria-label={
                    section.changed
                      ? `${section.label}, changed`
                      : section.label
                  }
                  aria-describedby={detailId}
                  className={settingsRailRowClassName(open === section.id)}
                >
                  <SettingsMasterItem
                    icon={<section.icon className="size-4 shrink-0" />}
                    label={section.label}
                    trailing={section.changed ? <ChangedDot /> : null}
                    detail={section.detail}
                    place="rail"
                    detailId={detailId}
                  />
                </TabsPrimitive.Trigger>
              );
            })}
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
            {/* Beside the rail, scroll the body and keep the header fixed.
              No row passes under either, so neither needs an opaque fill.
              Name the container so rows shared with the editor inspector
              can target this pane's width. */}
            <div
              {...SETTINGS_AREA_BODY_PROPS}
              className="@container/section -mx-5 flex flex-col gap-4 px-5 pt-4 pb-5 md:min-h-0 md:flex-1 md:@min-[37.75rem]/settings-page:overflow-y-auto"
            >
              {renderBody(section.id)}
            </div>
          </TabsPrimitive.Content>
        ))}
      </SettingsMasterDetail>
    </TabsPrimitive.Root>
  );
}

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
