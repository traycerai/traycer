/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A website address where credit or a plan is bought may be shown only as far
 * as `lib/buying` allows. A file that uses one has to ask: it imports from
 * `lib/buying`, `hooks/buying` or `components/buying`. Nor may it decide for
 * itself by asking whether this is the installed app.
 */
const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** These build an address and show nothing; whoever shows it asks. */
const ADDRESS_BUILDERS: ReadonlyMap<string, string> = new Map([
  ["lib/auth/platform-base-url.ts", "spells the website's billing pages"],
  [
    "lib/sandboxes/sandbox-row-lines.ts",
    "names the page that adds credit for a sandbox row's owner",
  ],
  [
    "hooks/sandboxes/use-configuration-billing-url.ts",
    "gives the page of whoever pays for a sandbox",
  ],
  ["hooks/auth/use-chat-billing-url.ts", "gives the page of a chat's payer"],
  [
    "hooks/auth/use-platform-billing-url.ts",
    "gives the signed-in account's page and a call's",
  ],
  [
    "components/settings/members/dashboard-urls.ts",
    "spells a team's dashboard pages",
  ],
]);

/** These read what the app is for something other than buying. */
const DECIDES_SOMETHING_ELSE: ReadonlyMap<string, string> = new Map([
  ["components/auth/user-menu.tsx", "no tooltip of the name in the app"],
  [
    "components/layout/shell/mobile-nav-drawer.tsx",
    "which kind of drawer the app draws",
  ],
]);

const BILLING_ADDRESS =
  /^(?:resolvePlatformBillingUrl|billingPathFor|addCreditsUrl|sandboxAddCreditsUrl|teamBillingUrl|seatsManagementUrl|use\w*BillingUrl\w*|\w*Billing\w*(?:Url|Path)\w*)$/;
const MAY_NAME_AN_ADDRESS =
  /Billing|addCreditsUrl|AddCreditsUrl|seatsManagementUrl/;
const BUYING_MODULE = /(?:^|\/)(?:lib|hooks|components)\/buying\//;
const APP_READS = new Set(["isMobileApp", "getMobileAppPlatform"]);

interface SourceFacts {
  /** The line of the first billing address used, or `null` for none. */
  readonly addressLine: number | null;
  readonly asksTheRule: boolean;
  /** The line of the first read of which app this is, or `null` for none. */
  readonly appReadLine: number | null;
}

/** Reads the code alone: a comment or a string names nothing. */
function factsOf(file: string, text: string): SourceFacts {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let addressLine: number | null = null;
  let appReadLine: number | null = null;
  let asksTheRule = false;
  const lineOf = (node: ts.Node): number =>
    source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      BUYING_MODULE.test(node.moduleSpecifier.text)
    ) {
      asksTheRule = true;
    }
    if (ts.isIdentifier(node)) {
      if (BILLING_ADDRESS.test(node.text)) addressLine ??= lineOf(node);
      if (APP_READS.has(node.text)) appReadLine ??= lineOf(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { addressLine, asksTheRule, appReadLine };
}

/** What is wrong with one source file, as `file:line why`. */
function problemsOf(file: string, text: string): ReadonlyArray<string> {
  if (ADDRESS_BUILDERS.has(file) || file.startsWith("lib/buying/")) return [];
  const facts = factsOf(file, text);
  if (facts.addressLine === null) return [];
  const problems: string[] = [];
  if (!facts.asksTheRule) {
    problems.push(
      `${file}:${facts.addressLine} uses a billing address and does not ask lib/buying`,
    );
  }
  if (facts.appReadLine !== null && !DECIDES_SOMETHING_ELSE.has(file)) {
    problems.push(
      `${file}:${facts.appReadLine} asks which app this is beside a billing address`,
    );
  }
  return problems;
}

/**
 * Vite's glob keys are the file list: with no query and no `eager`, nothing is
 * loaded. They start at the app (`/src/...`).
 */
const SOURCE_FILES: ReadonlyArray<string> = Object.keys(
  import.meta.glob([
    "/src/**/*.{ts,tsx}",
    "!/src/**/*.d.ts",
    "!/src/**/__tests__/**",
    "!/src/**/*.{test,measure}.{ts,tsx}",
  ]),
).map((key) => key.slice("/src/".length));

function read(file: string): string {
  return readFileSync(path.join(SRC_DIR, file), "utf8");
}

describe("every place that uses a billing address asks what may be said", () => {
  it("holds for every source file", () => {
    const problems = SOURCE_FILES.flatMap((file) => {
      const text = read(file);
      return MAY_NAME_AN_ADDRESS.test(text) ? problemsOf(file, text) : [];
    });

    expect(problems).toEqual([]);
  });

  it.each([...ADDRESS_BUILDERS.keys()])(
    "lists %s, which still builds an address",
    (file) => {
      expect(SOURCE_FILES).toContain(file);
      expect(factsOf(file, read(file)).addressLine).not.toBeNull();
    },
  );

  it.each([...DECIDES_SOMETHING_ELSE.keys()])(
    "excuses %s, which still reads the app beside an address",
    (file) => {
      expect(SOURCE_FILES).toContain(file);
      const facts = factsOf(file, read(file));
      expect(facts.addressLine).not.toBeNull();
      expect(facts.appReadLine).not.toBeNull();
    },
  );

  it("catches a place that does not ask", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        `const url = usePlatformBillingUrl();`,
      ),
    ).toEqual([
      "components/sample.tsx:1 uses a billing address and does not ask lib/buying",
    ]);
  });

  it("passes a place that asks", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        [
          `import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";`,
          `const url = usePlatformBillingUrl();`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("passes a place that only mentions an address in a comment", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        `// usePlatformBillingUrl gives the page.\nexport const a = 1;`,
      ),
    ).toEqual([]);
  });

  it("catches a place that decides by the app it is in", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        [
          `import { showsPlans } from "@/lib/buying/buying-offer";`,
          `const url = isMobileApp() ? null : teamBillingUrl(base, team);`,
        ].join("\n"),
      ),
    ).toEqual([
      "components/sample.tsx:2 asks which app this is beside a billing address",
    ]);
  });
});
