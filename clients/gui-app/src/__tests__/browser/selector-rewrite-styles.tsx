import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import "@/lib/theme-applier";
import "@/index.css";
import originalIndexCss from "@/index.css?inline";

/**
 * THE APP'S STYLESHEET AS THE PACKAGED RENDERER SHIPS IT, AROUND THE REAL
 * COMPONENTS THAT USE THE REWRITTEN SELECTORS.
 *
 * `selectorAncestorFilter()` rewrites selectors the style engine would
 * otherwise try on every element. `browser-tests/selector-rewrite-styles.spec.ts`
 * reads the styles those rules produce on real elements: an open dropdown menu
 * (`focus:**:`), an open select (`*:[span]:last:`), `space-y-*` and `divide-y`
 * children (`:where(& > :not(:last-child))`), markdown (`.prose` lists) and an
 * open popover (the shared surface fill).
 */
const MARKDOWN = [
  "# Heading",
  "",
  "A paragraph with `code` and a [link](https://example.com).",
  "",
  "- one",
  "  - nested one",
  "    - nested two",
  "- two",
  "",
  "1. first",
  "   1. inner first",
  "2. second",
  "",
  "> a quote",
  "",
  "```ts",
  "const x = 1;",
  "```",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "---",
  "",
  "Last paragraph.",
].join("\n");

function Markdown(): ReactElement {
  return (
    <TraycerMarkdown
      className={null}
      proseSize="normal"
      components={null}
      remarkPlugins={null}
      rehypePlugins={null}
      quotable={false}
      isStreaming={false}
    >
      {MARKDOWN}
    </TraycerMarkdown>
  );
}

declare global {
  interface Window {
    __originalIndexCss: string;
  }
}

const queryClient = new QueryClient();

/**
 * `index.css` as Vite compiles it when imported `?inline`: Tailwind has run,
 * and `selectorAncestorFilter()` skips this import, so it is the sheet the
 * plugin receives as it is. The spec reads it to compare with the sheet the
 * page was served.
 */
window.__originalIndexCss = originalIndexCss;

export function Fixture(): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent data-testid="menu">
            <DropdownMenuItem data-testid="menu-item-a">
              <span className="text-muted-foreground" data-testid="menu-span-a">
                Alpha
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="menu-item-b">
              <span className="text-muted-foreground" data-testid="menu-span-b">
                Beta
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Select open defaultValue="a">
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a" data-testid="select-item">
              Alpha
            </SelectItem>
            <SelectItem value="b">Beta</SelectItem>
          </SelectContent>
        </Select>
        <Popover open>
          <PopoverContent data-testid="popover">Popover</PopoverContent>
        </Popover>
        <span
          data-testid="popover-token"
          style={{ background: "var(--popover)" }}
        />
        <div data-testid="space" className="space-y-1">
          <div>one</div>
          <div>two</div>
          <div>three</div>
        </div>
        <div data-testid="divide" className="divide-y">
          <div>one</div>
          <div>two</div>
          <div>three</div>
        </div>
        <div data-testid="prose-alone" style={{ width: 640 }}>
          <Markdown />
        </div>
        <div data-testid="shapes">
          <div data-slot="tooltip-content">
            <Kbd>K</Kbd>
          </div>
          <div className="prose prose-sm md-prose tc-editor-prose ProseMirror">
            <ul>
              <li>
                <p>parent</p>
                <ul>
                  <li>
                    <p>child one</p>
                  </li>
                  <li>
                    <p>child two</p>
                  </li>
                </ul>
              </li>
              <li>
                <p>two a</p>
                <p>two b</p>
              </li>
            </ul>
            <ol>
              <li>
                <p>a</p>
                <p>b</p>
              </li>
            </ol>
          </div>
          <ul className="m-0 flex list-none flex-col gap-1.5 pl-0">
            <li>
              <div className="prose prose-sm md-prose">
                <div data-tailmark>
                  <p>intro</p>
                  <ul>
                    <li>x</li>
                  </ul>
                  <p>outro</p>
                </div>
              </div>
            </li>
          </ul>
          <div className="space-y-1">
            <div className="space-y-1">
              <div>a</div>
              <div>b</div>
            </div>
            <div>c</div>
          </div>
          <div className="divide-y">
            <div className="divide-y">
              <div>a</div>
              <div>b</div>
            </div>
            <div>c</div>
          </div>
          <div className="group">
            <div className="group">
              <span>inner</span>
            </div>
            <span>sibling</span>
          </div>
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("selector rewrite fixture root missing");
createRoot(root).render(<Fixture />);
