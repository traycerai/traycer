/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A website address where credit or a plan is bought may be shown only as far
 * as `lib/buying` allows. In a file that uses one:
 *
 * - it asks: it uses a value of `lib/buying`, `hooks/buying` or
 *   `components/buying` that reads what this app may say. A type asks nothing.
 * - the address goes only to an opener from `hooks/buying`, which asks again at
 *   the press, and is handed on only under a name that says what it is.
 * - it does not decide for itself by asking whether this is the installed app.
 *
 * An address is a name that says so, a path written by hand, or whatever a file
 * builds from either.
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
  /^(?:addCreditsUrl|sandboxAddCreditsUrl|seatsManagementUrl|\w*[bB]illing\w*(?:Url|Path|Href)\w*)$/;
/** The path of a page that sells, at the end of a path or before its query. */
const BILLING_PATH = /\/(?:billing|seat-management)(?![\w-])/;
const MAY_NAME_AN_ADDRESS =
  /[bB]illing|addCreditsUrl|AddCreditsUrl|seatsManagementUrl|seat-management/;
const BUYING_MODULE = /(?:^|\/)(?:lib|hooks|components)\/buying\//;
/** The values of those modules that read what this app may say. */
const ASKS_THE_RULE = new Set([
  "CreditRemedy",
  "buyingOfferOf",
  "currentBuyingOffer",
  "showsPlans",
  "useBuyingOffer",
  "useOpenBillingPage",
  "useOpenPlanPage",
]);
const GUARDED_OPENER_HOOKS = new Set(["useOpenBillingPage", "useOpenPlanPage"]);
/** They make one address of another. */
const ADDRESS_MAKERS = new Set(["addCreditsUrl", "dashboardUrl"]);
const APP_READS = new Set(["isMobileApp", "getMobileAppPlatform"]);

interface SourceFacts {
  /** The line of the first billing address used, or `null` for none. */
  readonly addressLine: number | null;
  readonly asksTheRule: boolean;
  /** The line of the first read of which app this is, or `null` for none. */
  readonly appReadLine: number | null;
  /** The lines that hand an address to something that does not ask. */
  readonly unguardedLines: ReadonlyArray<number>;
}

/** A name a file gives an address, or a function that returns one. */
interface AddressName {
  readonly name: string;
  readonly scope: ts.Node;
  readonly returnsIt: boolean;
}

/** The last name of a callee or a property: `openLink` of `host.openLink`. */
function lastNameOf(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  return ts.isPropertyAccessExpression(node) ? node.name.text : null;
}

function isFunction(node: ts.Node): node is ts.ArrowFunction {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/** What a function gives back: its expression, or what its body returns. */
function returnsOf(fn: ts.ArrowFunction): ReadonlyArray<ts.Expression> {
  if (!ts.isBlock(fn.body)) return [fn.body];
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) {
      returned.push(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  return returned;
}

function scopeOf(node: ts.Node): ts.Node {
  let scope = node.parent;
  while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  return scope;
}

/** Follows an address from where a file gets it to where the file hands it. */
class AddressFlow {
  private readonly named: AddressName[] = [];

  constructor(source: ts.SourceFile) {
    // Names build on names, so it reads again until it finds no new one.
    let found = -1;
    while (found !== this.named.length) {
      found = this.named.length;
      this.collect(source);
    }
  }

  isAddress(node: ts.Expression): boolean {
    if (ts.isStringLiteralLike(node)) return BILLING_PATH.test(node.text);
    if (ts.isTemplateExpression(node)) {
      return [
        BILLING_PATH.test(node.head.text),
        ...node.templateSpans.flatMap((span) => [
          this.isAddress(span.expression),
          BILLING_PATH.test(span.literal.text),
        ]),
      ].includes(true);
    }
    if (ts.isIdentifier(node)) {
      return BILLING_ADDRESS.test(node.text) || this.isNamed(node, false);
    }
    if (ts.isPropertyAccessExpression(node)) {
      return BILLING_ADDRESS.test(node.name.text);
    }
    if (ts.isCallExpression(node)) return this.isAddressCall(node);
    if (ts.isConditionalExpression(node)) {
      return this.isAddress(node.whenTrue) || this.isAddress(node.whenFalse);
    }
    if (ts.isBinaryExpression(node)) {
      return this.isAddress(node.left) || this.isAddress(node.right);
    }
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node)
    ) {
      return this.isAddress(node.expression);
    }
    return false;
  }

  private isAddressCall(node: ts.CallExpression): boolean {
    const callee = lastNameOf(node.expression);
    if (callee === null) return false;
    if (ADDRESS_MAKERS.has(callee)) {
      return node.arguments.some((given) => this.isAddress(given));
    }
    return (
      BILLING_ADDRESS.test(callee) ||
      (ts.isIdentifier(node.expression) && this.isNamed(node.expression, true))
    );
  }

  private isNamed(node: ts.Identifier, returnsIt: boolean): boolean {
    return this.named.some(
      (entry) =>
        entry.name === node.text &&
        entry.returnsIt === returnsIt &&
        entry.scope.pos <= node.pos &&
        node.end <= entry.scope.end,
    );
  }

  private collect(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const value = node.initializer;
      if (value !== undefined) this.name(node.name, value);
    }
    if (
      ts.isBindingElement(node) &&
      ts.isIdentifier(node.name) &&
      node.propertyName !== undefined &&
      ts.isIdentifier(node.propertyName) &&
      BILLING_ADDRESS.test(node.propertyName.text)
    ) {
      this.add(node.name, false);
    }
    ts.forEachChild(node, (child) => this.collect(child));
  }

  private name(name: ts.Identifier, value: ts.Expression): void {
    if (isFunction(value)) {
      if (returnsOf(value).some((returned) => this.isAddress(returned))) {
        this.add(name, true);
      }
    } else if (this.isAddress(value)) {
      this.add(name, false);
    }
  }

  private add(name: ts.Identifier, returnsIt: boolean): void {
    if (this.isNamed(name, returnsIt)) return;
    this.named.push({ name: name.text, scope: scopeOf(name), returnsIt });
  }
}

/** The names a file imports from the buying modules as values that ask. */
function askingImportsOf(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !BUYING_MODULE.test(statement.moduleSpecifier.text)
    ) {
      continue;
    }
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (
      clause === undefined ||
      clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
      bindings === undefined ||
      !ts.isNamedImports(bindings)
    ) {
      continue;
    }
    for (const specifier of bindings.elements) {
      const imported = (specifier.propertyName ?? specifier.name).text;
      if (!specifier.isTypeOnly && ASKS_THE_RULE.has(imported)) {
        names.add(specifier.name.text);
      }
    }
  }
  return names;
}

/** `openIt` of `const openIt = useOpenBillingPage()`. */
function guardedOpenersOf(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer) &&
      GUARDED_OPENER_HOOKS.has(lastNameOf(node.initializer.expression) ?? "")
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** Whether this call may be given an address. */
function mayTakeAnAddress(
  call: ts.CallExpression,
  guardedOpeners: ReadonlySet<string>,
): boolean {
  const callee = lastNameOf(call.expression);
  return (
    callee !== null &&
    (ADDRESS_MAKERS.has(callee) ||
      (ts.isIdentifier(call.expression) && guardedOpeners.has(callee)))
  );
}

/** The value of `name={value}` or `name="value"`, or `null` for none. */
function valueOf(attribute: ts.JsxAttribute): ts.Expression | null {
  const given = attribute.initializer;
  if (given === undefined) return null;
  if (ts.isStringLiteral(given)) return given;
  return ts.isJsxExpression(given) ? (given.expression ?? null) : null;
}

/** Whether this gives an address to what neither asks nor says what it is. */
function handsOnUnguarded(
  node: ts.Node,
  flow: AddressFlow,
  guardedOpeners: ReadonlySet<string>,
): boolean {
  if (ts.isCallExpression(node)) {
    return (
      !mayTakeAnAddress(node, guardedOpeners) &&
      node.arguments.some((given) => flow.isAddress(given))
    );
  }
  if (!ts.isJsxAttribute(node) || BILLING_ADDRESS.test(node.name.getText())) {
    return false;
  }
  const given = valueOf(node);
  return given !== null && flow.isAddress(given);
}

function isWrittenAddress(node: ts.Node, flow: AddressFlow): boolean {
  return (
    (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) &&
    flow.isAddress(node)
  );
}

/** Reads the code alone: a comment names nothing. */
function factsOf(file: string, text: string): SourceFacts {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const flow = new AddressFlow(source);
  const asking = askingImportsOf(source);
  const guardedOpeners = guardedOpenersOf(source);
  const unguarded = new Set<number>();
  let addressLine: number | null = null;
  let appReadLine: number | null = null;
  let asksTheRule = false;
  const lineOf = (node: ts.Node): number =>
    source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      if (BILLING_ADDRESS.test(node.text)) addressLine ??= lineOf(node);
      if (APP_READS.has(node.text)) appReadLine ??= lineOf(node);
      if (asking.has(node.text)) asksTheRule = true;
    }
    if (isWrittenAddress(node, flow)) addressLine ??= lineOf(node);
    if (handsOnUnguarded(node, flow, guardedOpeners)) {
      unguarded.add(lineOf(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return {
    addressLine,
    asksTheRule,
    appReadLine,
    unguardedLines: [...unguarded],
  };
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
  return [
    ...problems,
    ...facts.unguardedLines.map(
      (line) =>
        `${file}:${line} hands a billing address to something that does not ask lib/buying`,
    ),
  ];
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
          `import { useOpenBillingPage } from "@/hooks/buying/use-buying-offer";`,
          `const url = usePlatformBillingUrl();`,
          `const openPage = useOpenBillingPage();`,
          `const press = () => openPage(addCreditsUrl(url), null);`,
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
          `const url = isMobileApp() || !showsPlans() ? null : teamBillingUrl(base, team);`,
        ].join("\n"),
      ),
    ).toEqual([
      "components/sample.tsx:2 asks which app this is beside a billing address",
    ]);
  });

  it.each([
    `import type { BuyingOffer } from "@/lib/buying/buying-offer";`,
    `import { type BuyingOffer } from "@/lib/buying/buying-offer";`,
    `import { ADD_CREDIT_ON_WEBSITE } from "@/lib/buying/buying-offer";`,
    `import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";`,
  ])("does not take an import alone for asking: %s", (line) => {
    expect(
      problemsOf(
        "components/sample.tsx",
        [line, `const url = usePlatformBillingUrl();`].join("\n"),
      ),
    ).toEqual([
      "components/sample.tsx:2 uses a billing address and does not ask lib/buying",
    ]);
  });

  /** A file that asks, so that only where its address goes is wrong. */
  const ASKS = [
    `import { useBuyingOffer, useOpenBillingPage } from "@/hooks/buying/use-buying-offer";`,
    `const offer = useBuyingOffer();`,
    `const openBillingPage = useOpenBillingPage();`,
  ];

  it.each([
    {
      how: "written by hand",
      line: `void openLink("https://example.test/billing?from=app", "account", null);`,
    },
    {
      how: "made from a path written by hand",
      line: `void openLink(dashboardUrl(signInUrl, "/billing"), "account", null);`,
    },
    {
      how: "made from a template",
      line: "void openLink(`${origin}/team/${slug}/seat-management`, 'account', null);",
    },
    {
      how: "received as a prop",
      line: `const press = () => void props.openLink(props.billingUrl, "account", null);`,
    },
    {
      how: "received as a prop under another name",
      line: `const Sample = ({ billingUrl: url }) => { window.open(url); };`,
    },
    {
      how: "kept under another name",
      line: `const page = offer === "link" ? teamBillingUrl(base, team) : null; void openLink(page ?? base);`,
    },
    {
      how: "returned by a function of the file",
      line: `const page = () => { return teamBillingUrl(base, team); }; void openLink(page());`,
    },
    {
      how: "in a link of its own",
      line: `const view = <a href={billingUrl}>Add credits</a>;`,
    },
    {
      how: "handed on under a name that hides it",
      line: `const view = <LinkButton url={billingUrl} />;`,
    },
  ])("catches an address $how that skips the opener", ({ line }) => {
    expect(
      problemsOf("components/sample.tsx", [...ASKS, line].join("\n")),
    ).toEqual([
      "components/sample.tsx:4 hands a billing address to something that does not ask lib/buying",
    ]);
  });

  it("catches an address written by hand where nothing asks", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        `const url = "https://example.test/team/acme/billing";`,
      ),
    ).toEqual([
      "components/sample.tsx:1 uses a billing address and does not ask lib/buying",
    ]);
  });

  it("passes an address handed on under its own name", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        [...ASKS, `const view = <AddCredits billingUrl={billingUrl} />;`].join(
          "\n",
        ),
      ),
    ).toEqual([]);
  });

  it("passes another page opened from a file that has an address", () => {
    expect(
      problemsOf(
        "components/sample.tsx",
        [
          ...ASKS,
          `const press = () => openBillingPage(billingUrl, null);`,
          `void openLink("https://example.test/billing-plan-words", "docs", null);`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});
