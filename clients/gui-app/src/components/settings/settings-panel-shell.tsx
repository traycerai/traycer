import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { PersonalPageHeaderStatus } from "@/components/settings/personal/personal-page-frame";
import { SettingsPhoneScopeLine } from "@/components/settings/settings-phone-scope-line";

// Cap wide panels at 1536px at default scale so labels and controls read as a
// pair even on a large display.
const WIDE_PANEL_MAX_WIDTH = "max-w-[96rem]";

interface SettingsPanelShellProps {
  title: string;
  scopeControl?: ReactNode;
  description?: ReactNode;
  /** The description already names the selected environment. */
  descriptionIncludesScope?: boolean;
  /** Optional control rendered at the top-right of the header (e.g. refresh). */
  headerAction?: ReactNode;
  /**
   * Several controls beside the title, each placed on the header's own line, so
   * a narrow page can wrap one of them under the title and keep the rest there.
   */
  headerControls?: ReactNode;
  /**
   * Tabbed panels establish the `settings-page` container. Below 37.75rem,
   * release the fixed height so the settings pane scrolls the whole page.
   */
  tabs?: ReactNode;
  /**
   * Stretch the panel to let its body own scrolling. The body’s root must
   * stretch too.
   */
  fillHeight?: boolean;
  /**
   * Keep the body’s minimum height under `fillHeight`. Short windows scroll the
   * whole page.
   */
  growWithContent?: boolean;
  /**
   * Give two-pane layouts more space. Compact modals keep the standard width.
   */
  wide?: boolean;
  /** Extra classes for the body card - e.g. a `max-h-*` cap under `fillHeight`. */
  bodyClassName?: string;
  children: ReactNode;
}

export function SettingsPanelShell(props: SettingsPanelShellProps) {
  const {
    title,
    description,
    headerAction,
    headerControls,
    tabs,
    fillHeight,
    growWithContent,
    bodyClassName,
    children,
  } = props;
  const compact = useSettingsDensity() === "compact";
  const hasTabs = tabs !== undefined;
  // Beside a search field only the title should take horizontal space.
  // Let the environment line use the full width below the controls.
  const shareHeader = Boolean(headerControls) && props.descriptionIncludesScope;
  const content = (
    <>
      <header
        className={cn(
          // Wraps so a long title + trailing action don't overflow a phone.
          "flex flex-wrap items-start justify-between gap-4",
          { "sm:gap-x-2 sm:gap-y-1": shareHeader },
          compact ? "mb-4" : "mb-8",
          hasTabs && (compact ? "mb-2" : "mb-6"),
        )}
      >
        <div
          className={cn(
            "min-w-0 space-y-2",
            headerControls !== undefined && "mr-auto",
            { "sm:contents sm:space-y-0": shareHeader },
          )}
        >
          <h1
            className={cn(
              "font-semibold text-foreground",
              { "sm:mr-auto": shareHeader },
              compact ? "text-title-md" : "text-title-lg",
            )}
          >
            {title}
          </h1>
          {props.descriptionIncludesScope ? null : <SettingsPhoneScopeLine />}
          {description ? (
            <p
              className={cn(
                "max-w-[72ch] wrap-anywhere text-ui-sm text-muted-foreground",
                { "sm:order-last sm:max-w-none sm:basis-full": shareHeader },
              )}
            >
              {description}
            </p>
          ) : null}
          {/* Only Personal pages supply header status. */}
          <PersonalPageHeaderStatus />
          {props.scopeControl}
        </div>
        {headerAction === undefined ? null : (
          <div className="shrink-0">{headerAction}</div>
        )}
        {headerControls}
      </header>
      {hasTabs ? (
        <div className={cn("shrink-0 pt-2", compact ? "mb-4" : "mb-5")}>
          {tabs}
        </div>
      ) : null}
      <div
        data-settings-panel-body
        className={cn(
          "overflow-hidden rounded-xl border border-border/60 bg-card/40",
          fillHeight && "min-h-0 flex-1",
          // A zero basis would hide the content's height from `min-h-fit`.
          growWithContent && "flex-auto",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </>
  );
  return (
    <section
      data-settings-panel-shell
      className={shellClassName(props, compact)}
    >
      {hasTabs ? (
        <TabbedPage fillHeight={fillHeight === true} compact={compact}>
          {content}
        </TabbedPage>
      ) : (
        content
      )}
    </section>
  );
}

function shellClassName(
  props: SettingsPanelShellProps,
  compact: boolean,
): string {
  return cn(
    "mx-auto w-full",
    props.wide === true && !compact ? WIDE_PANEL_MAX_WIDTH : "max-w-5xl",
    compact ? "px-5 py-5" : "px-4 py-6 sm:px-8 sm:py-10",
    props.fillHeight && "flex h-full flex-col",
    props.growWithContent && "min-h-fit",
    props.tabs !== undefined && "@container/settings-page",
  );
}

function TabbedPage(props: {
  readonly fillHeight: boolean;
  readonly compact: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={cn(
        props.fillHeight &&
          "flex h-full flex-col @max-[37.75rem]/settings-page:h-auto",
        // Taller than the shell it is in, it runs over the shell's padding.
        props.fillHeight &&
          (props.compact
            ? "@max-[37.75rem]/settings-page:pb-5"
            : "@max-[37.75rem]/settings-page:pb-10"),
      )}
    >
      {props.children}
    </div>
  );
}
