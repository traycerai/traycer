/**
 * The dashboard's series palette. The shared series scale answers CSS
 * variables; these are their values in the app's light and dark themes.
 */
const light: Readonly<Record<string, string>> = {
  "harness-amp": "#d93e34",
  "harness-claude": "#d47628",
  "harness-codex": "#2a78d6",
  "harness-huggingface": "#9a6700",
  "harness-omp": "#c65300",
  "harness-opencode": "#303030",
  "harness-reasonix": "#0153e5",
  "series-1": "#2a78d6",
  "series-2": "#eb6834",
  "series-3": "#1baf7a",
  "series-4": "#eda100",
  "series-5": "#e87ba4",
  "series-6": "#008300",
  "series-7": "#4a3aa7",
  "series-8": "#e34948",
  "series-9": "#1e3a8a",
  "series-10": "#9a3412",
  "series-11": "#0f766e",
  "series-12": "#854d0e",
  "series-13": "#9d174d",
  "series-14": "#14532d",
  "series-15": "#312e81",
  "series-16": "#991b1b",
};
const dark: Readonly<Record<string, string>> = {
  "harness-amp": "#f35a4e",
  "harness-claude": "#e58a45",
  "harness-codex": "#3987e5",
  "harness-huggingface": "#ffd21e",
  "harness-omp": "#f97316",
  "harness-opencode": "#d8d8d8",
  "harness-reasonix": "#4f82ff",
  "series-1": "#3987e5",
  "series-2": "#d95926",
  "series-3": "#199e70",
  "series-4": "#c98500",
  "series-5": "#d55181",
  "series-6": "#008300",
  "series-7": "#9085e9",
  "series-8": "#e66767",
  "series-9": "#93c5fd",
  "series-10": "#fdba74",
  "series-11": "#6ee7b7",
  "series-12": "#fde047",
  "series-13": "#f9a8d4",
  "series-14": "#86efac",
  "series-15": "#c4b5fd",
  "series-16": "#fca5a5",
};

export function seriesColor(
  variable: string,
  isDark: boolean,
  other: string,
): string {
  const name = /--usage-([a-z0-9-]+)/.exec(variable)?.[1];
  return (name && (isDark ? dark : light)[name]) || other;
}
