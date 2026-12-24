import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MermaidBlock } from "@/markdown/components/mermaid-block";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A CHAT MERMAID DIAGRAM AND ITS FULLSCREEN DIALOG, IN CHROME.
 *
 * The production `MermaidBlock` chat renders, with its real mermaid render,
 * expand button and fullscreen dialog. The button before it is a keyboard
 * starting point for `browser-tests/mermaid-dialog-focus.spec.ts`, which
 * observes where native focus lands as the dialog opens and closes. The last
 * label is long for `browser-tests/mermaid-label-wrap.spec.ts`.
 */
const DIAGRAM =
  "flowchart LR\n  A[Touch] -->|opens| B[Native shell] --> C[App page with a label too long for one line of its box]";

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <TooltipProvider>
      <div className="grid w-full max-w-xl gap-3 p-4">
        <button type="button">Before the diagram</button>
        <MermaidBlock data-code={encodeURIComponent(DIAGRAM)} />
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
);
