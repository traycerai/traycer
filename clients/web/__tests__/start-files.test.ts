// @vitest-environment node
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import {
  loopOfFiles,
  planFiles,
  type StartModule,
} from "../scripts/start-files";
import { HIGHLIGHTER, START_ROOTS } from "../vite.config";

interface Source {
  readonly code: string;
  readonly importedIds: ReadonlyArray<string>;
  readonly moduleSideEffects: boolean;
}

/** `filler` is the size of the module's code, in bytes. */
function source(
  imports: string,
  importedIds: ReadonlyArray<string>,
  filler: number,
): Source {
  return {
    code: `${imports}\nexport const text = "${"x".repeat(filler)}";`,
    importedIds,
    moduleSideEffects: true,
  };
}

function plan(sources: ReadonlyMap<string, Source>, roots: string[]) {
  return planFiles({
    read: (id): StartModule | null => {
      const found = sources.get(id);
      return found === undefined
        ? null
        : { ...found, importedIds: [...found.importedIds] };
    },
    roots,
    pathOf: (id) => id,
  });
}

/** `m0` is a leaf and every other module imports the one before it. */
function chain(length: number, filler: number): Map<string, Source> {
  const sources = new Map<string, Source>();
  for (let at = 0; at < length; at += 1) {
    sources.set(
      `m${at}`,
      at === 0
        ? source("", [], filler)
        : source(`import "./m${at - 1}";`, [`m${at - 1}`], filler),
    );
  }
  return sources;
}

/** The planned files, each as its modules. */
function files(planned: ReadonlyMap<string, string>): string[][] {
  return [...Map.groupBy(planned, ([, file]) => file).values()].map((modules) =>
    modules.map(([id]) => id),
  );
}

it("starts from files that exist", () => {
  expect(
    [...START_ROOTS, HIGHLIGHTER].filter((file) => !existsSync(file)),
  ).toEqual([]);
});

it("joins small modules and leaves the root and what it does not need alone", () => {
  const sources = new Map([
    ["app", source('import "./a"; import "./b";', ["a", "b"], 10)],
    ["a", source("", [], 10)],
    ["b", source('import "./a";', ["a"], 10)],
    ["elsewhere", source("", [], 10)],
  ]);
  expect(files(plan(sources, ["app"]))).toEqual([["a", "b"]]);
});

it("cuts the running order into consecutive files", () => {
  const sources = chain(100, 50_000);
  const planned = files(plan(sources, ["m99"]));
  expect(planned.length).toBeGreaterThan(3);
  expect(planned.flat()).toEqual(
    Array.from({ length: 99 }, (_, at) => `m${at}`),
  );
});

it("keeps modules that import each other in one file", () => {
  const sources = chain(60, 50_000);
  // m5 to m45 in a circle, far over the size a file ends at.
  sources.set("m5", source('import "./m4"; import "./m45";', ["m4", "m45"], 9));
  const planned = plan(sources, ["m59"]);
  const circle = Array.from({ length: 41 }, (_, at) =>
    planned.get(`m${at + 5}`),
  );
  expect(circle).not.toContain(undefined);
  expect(new Set(circle).size).toBe(1);
});

it("leaves the files before and after an added module as they were", () => {
  const before = chain(200, 50_000);
  const after = new Map(before);
  after.set("new", source('import "./m99";', ["m99"], 50_000));
  after.set(
    "m100",
    source('import "./m99"; import "./new";', ["m99", "new"], 50_000),
  );
  const kept = new Set(files(plan(before, ["m199"])).map(String));
  const changed = files(plan(after, ["m199"])).filter(
    (file) => !kept.has(String(file)),
  );
  expect(changed.length).toBeLessThanOrEqual(2);
});

it("puts what the next root adds in files of its own", () => {
  const sources = new Map([
    ["entry", source('import "./a";', ["a"], 10)],
    ["app", source('import "./a"; import "./b";', ["a", "b"], 10)],
    ["a", source("", [], 10)],
    ["b", source("", [], 10)],
  ]);
  expect(files(plan(sources, ["entry", "app"]))).toEqual([["a"], ["b"]]);
});

it("follows a package's index only to the names taken from it", () => {
  const index = {
    code: `
      export { used } from "./used";
      export { unused } from "./unused";
      export * from "./more";
      import { inner } from "./inner";
      export { inner };
    `,
    importedIds: ["used", "unused", "more", "inner"],
    moduleSideEffects: false,
  };
  const pure = (name: string): [string, Source] => [
    name,
    {
      code: `export const ${name} = 1;`,
      importedIds: [],
      moduleSideEffects: false,
    },
  ];
  const sources = new Map([
    [
      "app",
      {
        code: 'import { used, more } from "package"; export const both = [used, more];',
        importedIds: ["index"],
        moduleSideEffects: true,
      },
    ],
    ["index", index],
    pure("used"),
    pure("unused"),
    pure("more"),
    pure("inner"),
  ]);
  expect(
    files(plan(sources, ["app"]))
      .flat()
      .toSorted(),
  ).toEqual(["index", "more", "used"]);

  sources.set("app", {
    code: 'import * as all from "package"; export const names = Object.keys(all);',
    importedIds: ["index"],
    moduleSideEffects: true,
  });
  expect(
    files(plan(sources, ["app"]))
      .flat()
      .toSorted(),
  ).toEqual(["index", "inner", "more", "unused", "used"]);
});

it("follows an import that runs code from a module that has no effect itself", () => {
  const sources = new Map([
    ["app", source('import { view } from "view";', ["view"], 10)],
    [
      "view",
      {
        code: 'import "./register"; export const view = 1;',
        importedIds: ["register"],
        moduleSideEffects: false,
      },
    ],
    ["register", source("", [], 10)],
  ]);
  expect(files(plan(sources, ["app"]))).toEqual([["register", "view"]]);
});

it("names one way around when files need each other", () => {
  expect(
    loopOfFiles(
      new Map([
        ["a.js", ["b.js"]],
        ["b.js", ["c.js", "d.js"]],
        ["c.js", []],
        ["d.js", ["b.js"]],
      ]),
    ),
  ).toEqual(["b.js", "d.js", "b.js"]);
  expect(
    loopOfFiles(
      new Map([
        ["a.js", ["b.js"]],
        ["b.js", []],
      ]),
    ),
  ).toBeNull();
});
