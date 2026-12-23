import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { SettingsIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

/**
 * THE REAL `Select`, OPEN, WITH THE TWO OPTION SHAPES CALL SITES USE.
 *
 * An icon then a label, and a label then a badge. Radix's `Select.ItemText`
 * drops the `className` it is given, so the row layout of an option's label
 * can only come from `SelectItem`'s own selector for its last child span.
 * `browser-tests/select-item-layout.spec.ts` reads that span's computed style
 * and the boxes it lays out.
 */
export function Fixture(): ReactElement {
  return (
    <div style={{ padding: 16 }}>
      <Select open>
        <SelectTrigger aria-label="Choice" />
        <SelectContent>
          <SelectItem value="icon-first" data-testid="icon-first">
            <SettingsIcon />
            Settings
          </SelectItem>
          <SelectItem value="badge-last" data-testid="badge-last">
            Plan
            <Badge>New</Badge>
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(
  <ResolvedThemeContext.Provider
    value={{ resolvedTheme: "light", themePreset: "traycer-green" }}
  >
    <Fixture />
  </ResolvedThemeContext.Provider>,
);
