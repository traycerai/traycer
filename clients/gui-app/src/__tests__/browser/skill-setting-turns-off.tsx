import { useEffect, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { SkillModeSelect } from "@/components/settings/skill-store/skill-mode-select";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import "@/index.css";

/**
 * THE REAL SETTING OF A SKILL. The window event `self-evolving-off` turns its
 * first value off, as a read of the list does once two changes wait.
 */
export function Fixture(): ReactElement {
  const [off, setOff] = useState(false);
  useEffect(() => {
    const turnOff = (): void => setOff(true);
    window.addEventListener("self-evolving-off", turnOff);
    return () => window.removeEventListener("self-evolving-off", turnOff);
  }, []);
  return (
    <div style={{ padding: 16 }}>
      <SkillModeSelect
        value="supervised"
        options={[
          { setting: "self_evolving", description: "First", off },
          { setting: "supervised", description: "Second", off: false },
          { setting: "frozen", description: "Third", off: false },
        ]}
        disabled={false}
        memberReadOnly={false}
        pending={false}
        ariaLabel="Skill setting"
        onChange={() => {}}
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
