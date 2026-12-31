import { describe, expect, it } from "vitest";
import { sandboxTheme, sandboxThemeVariables } from "../theme-map";

const read = (token: string): string => `<${token}>`;

// The names the MCP Apps spec (2026-01-26) defines for `styles.variables`
// that Traycer fills.
const SPEC_NAMES = [
  "--color-background-primary",
  "--color-background-secondary",
  "--color-background-tertiary",
  "--color-background-inverse",
  "--color-background-info",
  "--color-background-danger",
  "--color-background-success",
  "--color-background-warning",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-tertiary",
  "--color-text-inverse",
  "--color-text-info",
  "--color-text-danger",
  "--color-text-success",
  "--color-text-warning",
  "--color-border-primary",
  "--color-border-secondary",
  "--color-border-danger",
  "--color-ring-primary",
  "--font-sans",
  "--font-mono",
  "--border-radius-sm",
  "--border-radius-md",
  "--border-radius-lg",
];

describe("sandboxThemeVariables", () => {
  it("fills every spec variable name from the app's resolved tokens", () => {
    const variables = sandboxThemeVariables(read);
    for (const name of SPEC_NAMES) {
      expect(variables[name], name).toBeTruthy();
    }
    expect(variables["--color-background-primary"]).toBe("<--background>");
    expect(variables["--color-text-primary"]).toBe("<--foreground>");
    expect(variables["--color-text-danger"]).toBe("<--destructive>");
    expect(variables["--font-sans"]).toBe("<--traycer-font-ui>");
  });

  it("tints status backgrounds over the page background", () => {
    expect(sandboxThemeVariables(read)["--color-background-danger"]).toBe(
      "color-mix(in oklab, <--destructive> 15%, <--background>)",
    );
  });

  it("derives the radius scale from the app radius", () => {
    const variables = sandboxThemeVariables(read);
    expect(variables["--border-radius-md"]).toBe("<--radius>");
    expect(variables["--border-radius-sm"]).toBe("calc(<--radius> - 2px)");
    expect(variables["--border-radius-lg"]).toBe("calc(<--radius> + 2px)");
  });
});

describe("sandboxTheme", () => {
  it("sends MCP Apps only the standard variables in either mode", () => {
    for (const mode of ["light", "dark"] as const) {
      const { variables } = sandboxTheme("app", mode, read);
      expect(Object.keys(variables).sort()).toEqual([...SPEC_NAMES].sort());
    }
  });

  it.each(["page", "wireframe"] as const)(
    "keeps the six terminal chart colors on a %s",
    (kind) => {
      const { variables } = sandboxTheme(kind, "dark", read);
      expect(variables).toEqual({
        ...sandboxTheme("app", "dark", read).variables,
        "--traycer-chart-1": "<--term-ansi-blue>",
        "--traycer-chart-2": "<--term-ansi-green>",
        "--traycer-chart-3": "<--term-ansi-yellow>",
        "--traycer-chart-4": "<--term-ansi-magenta>",
        "--traycer-chart-5": "<--term-ansi-cyan>",
        "--traycer-chart-6": "<--term-ansi-red>",
      });
    },
  );

  it("lets a page follow the app's mode and paint the transcript surface", () => {
    for (const mode of ["light", "dark"] as const) {
      const theme = sandboxTheme("page", mode, read);
      expect(theme.appliesToRoot).toBe(true);
      expect(theme.colorScheme).toBe(mode);
      expect(theme.background).toBe("<--background>");
    }
  });

  it("leaves an app's root to the app, which applies the host context itself", () => {
    for (const mode of ["light", "dark"] as const) {
      const theme = sandboxTheme("app", mode, read);
      expect(theme.appliesToRoot).toBe(false);
      expect(theme.colorScheme).toBe(mode);
      expect(theme.background).toBeNull();
      expect(theme.variables["--color-text-primary"]).toBe("<--foreground>");
    }
  });

  it("keeps wireframes a light canvas in either mode, with the variables still available", () => {
    for (const mode of ["light", "dark"] as const) {
      const theme = sandboxTheme("wireframe", mode, read);
      expect(theme.appliesToRoot).toBe(true);
      expect(theme.colorScheme).toBe("light");
      expect(theme.background).toBeNull();
      expect(theme.variables["--color-text-primary"]).toBe("<--foreground>");
    }
  });
});
