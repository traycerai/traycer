import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { PersonalPageHeaderStatus } from "@/components/settings/personal/personal-page-frame";
import { SettingsPhoneScopeLine } from "@/components/settings/settings-phone-scope-line";

// 1536px: a wide page fills the Settings pane up to a window of about 2300px,
// and on a 2560px screen its detail beside the list stays near 1150px, where a
// row's label and its control still read as one line.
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
   * The page's own tab row, between the header and the body card. A page that
   * has one is the container `settings-page`, as wide as its card, and a narrow
   * one (under 37.75rem) lets go of `fillHeight`: its header, tabs and card take
   * their own height, and the settings pane scrolls the lot, as on a phone.
   */
  tabs?: ReactNode;
  /**
   * Stretch the panel to the settings scroll container's height so its body can
   * own an internal scroll instead of growing the outer settings overlay scroll.
   * The body's root element must stretch (e.g. `h-full`). Screen-size aware: the
   * height follows the modal/route scroll container, never overflowing it.
   */
  fillHeight?: boolean;
  /**
   * With `fillHeight`, never shorter than the body's own content: in a window
   * too short for it the settings scroll container scrolls the whole page. For
   * a body whose inner scroll keeps a least height of its own.
   */
  growWithContent?: boolean;
  /**
   * Widen the column past the standard `max-w-5xl` to `WIDE_PANEL_MAX_WIDTH`,
   * for a two-pane page whose detail beside a list needs the room. Relaxed
   * density only: the compact modal keeps the standard column.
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
          {/* A Personal page's header content (Secrets' Details, the page's
              notices); nothing on any other page. */}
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
    // Phone gutters are tighter than the desktop panel's; the compact
    // (modal) density has its own, narrower pair.
    compact ? "px-5 py-5" : "px-4 py-6 sm:px-8 sm:py-10",
    props.fillHeight && "flex h-full flex-col",
    props.growWithContent && "min-h-fit",
    props.tabs !== undefined && "@container/settings-page",
  );
}

/** What a page with tabs draws in its container, as tall as `tabs` says. */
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
