import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

/**
 * THE REAL `Select` WHOSE CHOICE OPENS A QUESTION, as a skill's setting does.
 * The question takes the focus to Cancel while the key that chose is still down.
 */
export function Fixture(): ReactElement {
  const [asks, setAsks] = useState(false);
  return (
    <div style={{ padding: 16 }}>
      <Select value="first" onValueChange={() => setAsks(true)}>
        <SelectTrigger aria-label="Choice">
          <SelectValue>First</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="first">First</SelectItem>
          <SelectItem value="second">Second</SelectItem>
        </SelectContent>
      </Select>
      {/* Gone at once when cancelled, with no fading copy left to look at. */}
      {asks ? (
        <Dialog open onOpenChange={setAsks}>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Take the second?</DialogTitle>
            <DialogDescription>It replaces the first.</DialogDescription>
            <Button type="button" onClick={() => setAsks(false)}>
              Cancel
            </Button>
          </DialogContent>
        </Dialog>
      ) : null}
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
