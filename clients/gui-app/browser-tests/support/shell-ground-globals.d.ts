/**
 * The page-side probe of `src/__tests__/browser/shell-ground.tsx`.
 */
interface ShellGroundProbe {
  readonly setTheme: (mode: "light" | "dark", preset: string) => void;
}

interface Window {
  __shellGroundProbe?: ShellGroundProbe;
}
