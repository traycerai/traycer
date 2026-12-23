import type { ReactNode, RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import { useOneRowFit } from "@/components/settings/panels/use-provider-section-layout";
import { SettingsMasterSelect } from "@/components/settings/settings-master-detail";
import {
  SETTINGS_AREA_BODY_PROPS,
  useSettingsAreaStartsAtTop,
} from "@/components/settings/settings-master-detail-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

export interface SettingsArea<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly icon: LucideIcon;
  /** What the label does not say, or `null`. */
  readonly description: string | null;
  /** Whether the area differs from its defaults: a dot on its tab. */
  readonly changed: boolean;
}

/**
 * A long page drawn one area at a time: Appearance and Layout. A row of tabs
 * under the page title picks the area, and becomes one menu on a phone or where
 * the tabs do not fit on a line.
 *
 * Every area stays mounted, hidden while another is picked: a search result or
 * a link picks its area and then looks for its row, and Radix would mount a
 * picked area's children a commit after the pick.
 *
 * From `md` up the picked area's body is the page's one scroll box. It is
 * `relative` because a row's screen-reader text is absolutely positioned:
 * placed against an ancestor outside the box, it would stretch that ancestor
 * past the box and give the page a second scrollbar.
 */
export function SettingsAreaTabs<Id extends string>(props: {
  readonly rootRef: RefObject<HTMLDivElement | null>;
  /** Names the row of tabs: "Layout areas". */
  readonly label: string;
  /** Names the menu that replaces it: "Layout area". */
  readonly menuLabel: string;
  readonly areas: ReadonlyArray<SettingsArea<Id>>;
  readonly area: Id;
  readonly onAreaChange: (area: Id) => void;
  readonly renderArea: (area: Id) => ReactNode;
}): ReactNode {
  const { rootRef, areas, area, onAreaChange } = props;
  const mobile = useIsMobileViewport();
  const fit = useOneRowFit();
  useSettingsAreaStartsAtTop(rootRef, area);
  return (
    <Tabs
      ref={rootRef}
      value={area}
      onValueChange={(value) => {
        const next = areas.find((entry) => entry.id === value);
        if (next !== undefined) onAreaChange(next.id);
      }}
      data-settings-master-detail=""
      className="flex flex-col gap-0 md:h-full md:min-h-0"
    >
      <div {...fit.pickerProps} className="contents">
        {mobile || fit.overflow ? (
          <div className="shrink-0 max-md:border-b max-md:border-border/60 max-md:p-2">
            <SettingsMasterSelect
              label={props.menuLabel}
              value={area}
              options={areas.map((entry) => ({
                value: entry.id,
                label: entry.label,
                icon: <entry.icon className="size-4 shrink-0" />,
                trailing: entry.changed ? (
                  <ChangedDot className="size-1.5 shrink-0 rounded-full bg-info" />
                ) : null,
              }))}
              onSelect={onAreaChange}
            />
          </div>
        ) : null}
        {mobile ? null : (
          <div {...fit.slotProps}>
            <TabsList
              variant="line"
              aria-label={props.label}
              className="w-max min-w-full shrink-0 justify-start"
            >
              {areas.map((entry) => (
                <TabsTrigger
                  key={entry.id}
                  value={entry.id}
                  className="flex-none"
                >
                  {entry.label}
                  {entry.changed ? (
                    // Out of the flow, so no tab moves as it comes and goes.
                    <ChangedDot className="absolute top-0.5 -right-0.5 size-1.5 rounded-full bg-info" />
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        )}
      </div>
      {areas.map((entry) => (
        <TabsContent
          key={entry.id}
          value={entry.id}
          forceMount
          // Radix leaves a force-mounted pane visible.
          hidden={area !== entry.id}
          // Named by its area rather than by its tab, which the menu replaces.
          aria-labelledby={undefined}
          aria-label={entry.label}
          // Every area starts with a control, so the pane is not a Tab stop of
          // its own.
          tabIndex={-1}
          className="flex flex-col md:min-h-0"
        >
          <div
            {...SETTINGS_AREA_BODY_PROPS}
            className="@container relative flex flex-col gap-4 px-5 pt-4 pb-6 md:-mx-5 md:min-h-0 md:flex-1 md:overflow-y-auto md:[scrollbar-gutter:stable]"
          >
            {entry.description === null ? null : (
              <p className="max-w-[72ch] text-ui-sm text-muted-foreground">
                {entry.description}
              </p>
            )}
            {props.renderArea(entry.id)}
          </div>
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** The dot a changed row draws, said in words for a screen reader. */
function ChangedDot(props: { readonly className: string }): ReactNode {
  return (
    <>
      <span
        aria-hidden
        data-testid="area-changed-dot"
        className={props.className}
      />
      <span className="sr-only">, changed</span>
    </>
  );
}
