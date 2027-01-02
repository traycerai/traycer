import { readFileSync } from "node:fs";
import path from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import typographyPlugin from "../../vite/tailwindcss-typography.ts";

describe("tailwindcss-typography plugin", () => {
  it("wires index.css through the class-selector wrapper and emits zero [class~=] attribute selectors", async () => {
    const indexCss = readFileSync(
      path.resolve(import.meta.dirname, "../index.css"),
      "utf8",
    );
    expect(indexCss).toContain('@plugin "../vite/tailwindcss-typography.ts";');
    expect(indexCss).not.toContain('@plugin "@tailwindcss/typography";');

    const pluginPath = path.resolve(
      import.meta.dirname,
      "../../vite/tailwindcss-typography.ts",
    );
    const compiler = await compile(
      `@tailwind utilities;\n@plugin "${pluginPath}";`,
      {
        base: import.meta.dirname,
        loadModule: (id, base) => {
          const resolved = path.resolve(base, id);
          return Promise.resolve({
            path: resolved,
            base: path.dirname(resolved),
            module: typographyPlugin,
          });
        },
      },
    );
    const css = compiler.build(["prose", "prose-sm", "dark:prose-invert"]);

    expect(css).toContain(".prose");
    expect(css).toContain(":not(:where(.not-prose");
    expect(css).toContain(":where(.lead)");
    expect(css).not.toContain('[class~="not-prose"]');
    expect(css).not.toContain("[class~=not-prose]");
    expect(css).not.toContain('[class~="lead"]');
    expect(css).not.toContain("[class~=lead]");
    // A sibling rule for any element restyles the page with every popup.
    expect(css).toContain("h2 + :is(h1, h2,");
    expect(css).not.toMatch(/[+~]\s*\*/);
  });
});
