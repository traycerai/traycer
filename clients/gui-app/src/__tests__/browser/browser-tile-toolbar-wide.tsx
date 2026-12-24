import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { BrowserTileToolbar } from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TILE } from "./browser-controller-stubs";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.example/sign-in",
  authnBaseUrl: "https://auth.example",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RunnerHostContext.Provider value={runnerHost}>
      <TooltipProvider>
        <div data-testid="browser-toolbar" className="w-[800px] bg-canvas">
          <BrowserTileToolbar
            controller={TILE}
            pictureInPicture={null}
            loading={false}
          />
        </div>
      </TooltipProvider>
    </RunnerHostContext.Provider>
  </QueryClientProvider>,
);
