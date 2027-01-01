/// <reference types="node" />

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Read the shared desktop and mobile coachmark rule directly because
// jsdom loads no stylesheet here.
const css = readFileSync(
  join(process.cwd(), "src/components/onboarding/onboarding.css"),
  "utf8",
);

describe(".onboarding-button", () => {
  it("is 40px tall under a precise pointer", () => {
    const start = css.indexOf(".onboarding-button {");
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(start, css.indexOf("}", start))).toContain(
      "min-height: 2.5rem;",
    );
  });

  it("clears the 44px touch target under a coarse one", () => {
    expect(css).toMatch(
      /@media \(pointer: coarse\) \{\s*\.onboarding-button \{\s*min-height: 2\.75rem;/,
    );
  });

  // An iPhone can miss the coarse pointer rule, so the width breakpoint
  // must independently enforce the 44px minimum.
  it("clears it again from the phone breakpoint, independently of the pointer", () => {
    const start = css.indexOf("@media (max-width: 767px) {");
    expect(start).toBeGreaterThan(-1);
    const phoneBlock = css.slice(start);
    expect(phoneBlock).toMatch(
      /\.onboarding-button \{\s*min-height: 2\.75rem;/,
    );
  });
});
