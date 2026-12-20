import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { Button } from "@/components/ui/button";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import {
  HostOverrideCountBadge,
  HostOverviewTabs,
} from "@/components/settings/panels/host-overview-tabs";
import {
  NO_HOST_OVERVIEW_TAB_BADGES,
  type HostOverviewTabBodies,
} from "@/components/settings/panels/host-overview-tab-state";
import { cn } from "@/lib/utils";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The desktop host tab strip inside the chrome that gives it its width:
 * the app side strip, the Settings rail, the capped settings shell, and the
 * Hosts list beside the detail. Eight tabs, two of them badged, with the
 * provider menu as the first control of the Providers body.
 */

function emptyBody(tab: HostOverviewTab): ReactNode {
  return <div data-testid={`fixture-tab-body-${tab}`} />;
}

function providersBody(): ReactNode {
  return (
    <div className="flex flex-col gap-4" data-testid="host-providers-tab">
      <div className="flex flex-col items-start gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="host-provider-menu-trigger"
        >
          Codex CLI
        </Button>
      </div>
    </div>
  );
}

function bodies(): HostOverviewTabBodies {
  return {
    overview: emptyBody("overview"),
    providers: providersBody(),
    variables: emptyBody("variables"),
    worktrees: emptyBody("worktrees"),
    ports: emptyBody("ports"),
    simulators: emptyBody("simulators"),
    data: emptyBody("data"),
    diagnostics: emptyBody("diagnostics"),
  };
}

export function Fixture(): ReactNode {
  return (
    <div className="flex h-safe-dvh w-full min-w-0 bg-background text-foreground">
      <div
        data-testid="fixture-side-strip"
        className={cn(
          "relative flex h-full min-h-0 shrink-0 flex-col",
          SIDE_STRIP_MAX_WIDTH_CLASS,
        )}
        style={{ width: SIDE_STRIP_DEFAULT_WIDTH_PX }}
      />
      <div
        data-settings-touch-scope
        className="flex min-h-0 min-w-0 flex-1 bg-background text-foreground"
      >
        <aside
          data-settings-sidebar
          className="flex w-[clamp(13rem,20vw,17rem)] shrink-0 flex-col border-r border-border/60"
        />
        <div
          data-settings-panel-pane
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
          <section
            data-settings-panel-shell
            className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6 sm:px-8 sm:py-10"
          >
            <div
              data-testid="hosts-two-pane"
              className="flex h-full min-h-0 flex-row"
            >
              <nav
                aria-label="Hosts"
                className="flex min-h-0 w-[clamp(13rem,30%,17.5rem)] shrink-0 flex-col border-r border-border/60"
              />
              <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
                <div className="flex min-h-0 min-w-0 flex-col rounded-xl border border-border/60 bg-card/40">
                  <HostOverviewTabs
                    tab="providers"
                    onSelectTab={() => undefined}
                    isMobile={false}
                    badges={{
                      ...NO_HOST_OVERVIEW_TAB_BADGES,
                      providers: (
                        <HostOverrideCountBadge
                          count={2}
                          testId="host-overview-providers-count"
                        />
                      ),
                      variables: (
                        <HostOverrideCountBadge
                          count={1}
                          testId="host-overview-variables-count"
                        />
                      ),
                    }}
                    bodies={bodies()}
                  />
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<Fixture />);
