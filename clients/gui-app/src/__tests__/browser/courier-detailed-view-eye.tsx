import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { NewBotsDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import {
  ComposerRowLead,
  ComposerWorkspaceRow,
} from "@/components/home/composer/composer-workspace-mode-row";
import { setNewBotsDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE VIEW EYE IN A COMPOSER FOOTER ROW (New task), in real Chrome.
 *
 * The real eye (`NewBotsDetailedViewToggle`) in the real composer footer row
 * (`ComposerWorkspaceRow` with `ComposerRowLead` and its `ViewEyeSlot`), beside
 * a trailing stand-in. `?w=320`: the row in a box that wide, as in a narrow
 * surface. `?detailed=1`: Detailed view is selected. `?theme=dark`: dark theme.
 */
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-detailed-view-eye",
  extra: {},
});

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH = PARAMS.get("w") === null ? null : Number(PARAMS.get("w"));
setNewBotsDetailedView(PARAMS.get("detailed") === "1");
if (PARAMS.get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}

export function EyeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <div
        className="flex h-safe-dvh w-full flex-col justify-end bg-background p-4 text-foreground"
        data-testid="eye-chat"
      >
        <div
          data-testid="eye-row-box"
          style={WIDTH === null ? undefined : { width: `${WIDTH}px` }}
        >
          <ComposerWorkspaceRow
            workspaceControls={
              <>
                <ComposerRowLead eye={<NewBotsDetailedViewToggle />}>
                  <span
                    data-testid="eye-host-slot"
                    className="truncate rounded border px-2 py-0.5 text-ui-sm"
                  >
                    This computer
                  </span>
                  <span
                    data-testid="eye-folder-slot"
                    className="truncate rounded border px-2 py-0.5 text-ui-sm"
                  >
                    a-long-workspace-folder-name / main
                  </span>
                </ComposerRowLead>
                <span
                  data-testid="eye-ring"
                  className="block size-5 rounded-full border-2"
                />
              </>
            }
          />
        </div>
      </div>
    </FixtureProviders>
  );
}

mountFixturePage(() => <EyeFixture />);
