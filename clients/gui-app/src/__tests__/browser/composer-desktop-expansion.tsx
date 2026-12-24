import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { sampleNoop } from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

const LONG_DRAFT = Array.from(
  { length: 24 },
  (_, index) =>
    `Slide ${index + 1}: Modular software factories let teams adopt agents one workflow at a time.`,
).join("\n\n");

/**
 * The real `ComposerShell` inside a desktop chat tile (a transformed layout
 * root beside a sidebar) and the real `overflow-hidden [scrollbar-gutter:stable]`
 * lower-surfaces overlay wrapper (`restored-chat-composer.tsx`).
 */
export function DesktopComposerExpansionFixture(): ReactElement {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [expanded, setExpanded] = useState(false);

  return (
    <TooltipProvider>
      <div className="flex h-full w-full bg-background">
        <aside
          data-probe-sidebar=""
          className="h-full w-1/5 shrink-0 border-r border-border bg-sidebar"
        />
        <main
          data-probe-tile=""
          className="relative flex-1 overflow-hidden bg-canvas [transform:translate3d(0,0,0)]"
        >
          <div
            data-chat-lower-surfaces-overlay=""
            className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 z-10 overflow-hidden [scrollbar-gutter:stable]"
          >
            <div className="pointer-events-auto mx-auto w-full max-w-3xl px-4 pb-4 pt-2">
              <ComposerShell
                expansion={{ expanded, onExpandedChange: setExpanded }}
                pickerStore={pickerStore}
                onDragOver={sampleNoop}
                onDragEnter={sampleNoop}
                onDragLeave={sampleNoop}
                onDrop={sampleNoop}
                dragOverlayVariant={null}
                utilityRail={null}
                attachmentsStrip={null}
                editor={
                  <div
                    data-composer-editor=""
                    contentEditable
                    suppressContentEditableWarning
                    role="textbox"
                    aria-multiline="true"
                    aria-label="Message"
                    className="block max-h-[min(38vh,18rem)] min-h-9 w-full overflow-y-auto scroll-py-3 whitespace-pre-wrap wrap-break-word bg-transparent text-ui leading-relaxed text-foreground focus:outline-none"
                  >
                    {LONG_DRAFT}
                  </div>
                }
                toolbar={
                  <div className="flex justify-end px-2.5 pb-2.5 pt-1 text-ui-xs text-muted-foreground">
                    Toolbar
                  </div>
                }
              />
            </div>
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<DesktopComposerExpansionFixture />);
