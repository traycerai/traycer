import type { Plugin, Rolldown } from "vite";
import { importMapOf } from "./import-map";

type BuiltChunk = Pick<
  Rolldown.OutputChunk,
  "fileName" | "imports" | "moduleIds"
>;

/** The page adds it back (`src/main.tsx`). */
const FOLDER = "/app-assets/";

/**
 * Lists in the page the files that a task needs and the app does not, so that a
 * page opened on a task asks for both at once (`src/main.tsx`). The app names
 * them only once it runs: a round trip more on a first visit, and on a later
 * one a compile that nothing else is waiting beside.
 */
export function listedTaskPageFiles(options: {
  readonly app: string;
  readonly taskPage: ReadonlyArray<string>;
}): Plugin {
  return {
    name: "traycer-task-page-files",
    apply: "build",
    generateBundle: {
      // After Vite has written the page.
      order: "post",
      handler(_options, bundle) {
        if (this.getModuleInfo(options.app) === null) return;
        const page = bundle["index.html"];
        if (page?.type !== "asset") throw new Error("The build has no page");
        const html = page.source.toString();
        const files = filesBeyondApp({
          chunks: Object.values(bundle).filter((file) => file.type === "chunk"),
          ...options,
        });
        const served = servedNames(html);
        const list = files.map((file) => {
          const url = served.get(`/${file}`) ?? `/${file}`;
          if (!url.startsWith(FOLDER)) throw new Error(`${url}: wrong folder`);
          return url.slice(FOLDER.length);
        });
        page.source = html.replace(
          "</body>",
          () =>
            `<script type="text/plain" id="task-page-files">${list.join(" ")}</script>\n</body>`,
        );
      },
    },
  };
}

/** What the chunks of `taskPage` need before they run and that of `app` does not. */
export function filesBeyondApp(input: {
  readonly chunks: ReadonlyArray<BuiltChunk>;
  readonly app: string;
  readonly taskPage: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const { chunks, app, taskPage } = input;
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const neededBy = (module: string): ReadonlySet<string> => {
    const start = chunks.find((chunk) => chunk.moduleIds.includes(module));
    if (start === undefined) throw new Error(`No built file holds ${module}`);
    // A set can grow while it is read: what it gains is read too.
    const needed = new Set([start.fileName]);
    for (const name of needed) {
      for (const next of byName.get(name)?.imports ?? []) needed.add(next);
    }
    return needed;
  };
  const held = neededBy(app);
  return [
    ...new Set(taskPage.flatMap((module) => [...neededBy(module)])),
  ].filter((name) => !held.has(name));
}

/** Files name each other by lasting names; the page's map says which file each is. */
function servedNames(html: string): ReadonlyMap<string, string> {
  const map: { readonly imports: Record<string, string> } = JSON.parse(
    importMapOf(html),
  );
  return new Map(Object.entries(map.imports));
}
