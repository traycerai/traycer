import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real `EpicShell` of a task whose session is not open yet, filling the
 * page as the task's column does. The shell draws its canvas frame and what
 * stands above it, which is what the spec measures.
 */

const root = document.getElementById("root");
if (root === null) throw new Error("no root");
root.style.cssText = "display:flex;height:100vh;width:100vw;";

createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <TooltipProvider>
      <div
        data-testid="column"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <EpicSurfaceActiveContext value>
          <EpicShell epicId="task-canvas-top" tabId="task-canvas-top-tab" />
        </EpicSurfaceActiveContext>
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
);
