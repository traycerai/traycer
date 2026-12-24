import { useEffect, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { SkillModeSelect } from "@/components/settings/skill-store/skill-mode-select";
import type { SkillMode } from "@/lib/skill-store/skill-store-answers";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

/**
 * THE REAL SETTING OF AN IMPORTED SKILL, on Supervised, which is not its first
 * value. The window event `self-evolving-off` turns Self-evolving off, as a
 * read of the list does once two changes wait.
 */
export function Fixture(): ReactElement {
  const [off, setOff] = useState(false);
  const [value, setValue] = useState<SkillMode>("supervised");
  useEffect(() => {
    const turnOff = (): void => setOff(true);
    window.addEventListener("self-evolving-off", turnOff);
    return () => window.removeEventListener("self-evolving-off", turnOff);
  }, []);
  return (
    <div style={{ padding: 16 }}>
      <SkillModeSelect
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
            off,
            onReview: null,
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
        onChange={setValue}
      />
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
