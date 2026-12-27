import { useEffect, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { SkillModeSelect } from "@/components/settings/skill-store/skill-mode-select";
import type { SkillMode } from "@/lib/skill-store/skill-store-answers";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

/**
 * THE REAL SETTING OF AN IMPORTED SKILL, on Supervised, which is not its first
 * value. The window event `self-evolving-off` turns Self-evolving off, as a
 * read of the list does once two changes wait. `decide-first` turns it off with
 * "Review" beside it, `decided` turns it back on and takes "Review" away, and
 * a press on "Review" says so on the page.
 */
export function Fixture(): ReactElement {
  const [off, setOff] = useState<"no" | "plain" | "decide-first">("no");
  const [reviewed, setReviewed] = useState(false);
  const [value, setValue] = useState<SkillMode>("supervised");
  useEffect(() => {
    const events = new AbortController();
    const on = (name: string, next: typeof off): void =>
      window.addEventListener(name, () => setOff(next), {
        signal: events.signal,
      });
    on("self-evolving-off", "plain");
    on("decide-first", "decide-first");
    on("decided", "no");
    return () => events.abort();
  }, []);
  return (
    <div style={{ padding: 16 }}>
      <SkillModeSelect
        look="boxed"
        paused={null}
        value={value}
        options={[
          {
            setting: "auto_update",
            description: "First",
            off: false,
            onReview: null,
          },
          {
            setting: "supervised",
            description: "Second",
            off: false,
            onReview: null,
          },
          {
            setting: "self_evolving",
            description: "Third",
            off: off !== "no",
            onReview: off === "decide-first" ? () => setReviewed(true) : null,
          },
          {
            setting: "frozen",
            description: "Fourth",
            off: false,
            onReview: null,
          },
        ]}
        disabled={false}
        memberReadOnly={false}
        pending={false}
        ariaLabel="Skill setting"
        paused={null}
        onChange={setValue}
      />
      {reviewed ? <p>The review opened.</p> : null}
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
