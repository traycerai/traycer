import type { Plugin, Rolldown } from "vite";

/**
 * Puts the grammars that `highlighter` loads on demand in one file. The first
 * code block needs all of them at once, and each in a file of its own is about
 * fifty requests. The many other grammars of the library keep their own files.
 */
export function joinedGrammars(highlighter: string): Plugin {
  let grammars: ReadonlySet<string> | null = null;
  return {
    name: "traycer-joined-grammars",
    apply: "build",
    config: () => ({
      build: {
        rolldownOptions: {
          output: {
            codeSplitting: {
              groups: [
                {
                  name: (id, graph) => {
                    grammars ??= grammarsOf(highlighter, (module) =>
                      graph.getModuleInfo(module),
                    );
                    return grammars.has(id) ? "grammars" : null;
                  },
                },
              ],
            },
          },
        },
      },
    }),
    renderStart() {
      grammars = null;
    },
    generateBundle(_options, bundle) {
      if (this.getModuleInfo(highlighter) === null) return;
      if (!Object.values(bundle).some((file) => file.name === "grammars")) {
        this.error(`No grammars found in what ${highlighter} loads`);
      }
    },
  };
}

function grammarsOf(
  highlighter: string,
  read: (id: string) => Rolldown.ModuleInfo | null,
): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (id: string): void => {
    if (found.has(id)) return;
    found.add(id);
    read(id)?.importedIds.forEach(visit);
  };
  (read(highlighter)?.dynamicallyImportedIds ?? [])
    .filter((id) => /\/langs\/[^/]+$/.test(id))
    .forEach(visit);
  return found;
}
