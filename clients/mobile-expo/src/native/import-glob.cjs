/**
 * Babel plugin for Vite's eager `import.meta.glob`, which Metro does not have:
 * the call becomes the map it stands for, from each path to what is there. A
 * file asked for by its URL gives the address of the asset in the app.
 */
const fs = require("node:fs");
const path = require("node:path");

const web = path.join(__dirname, "../../../gui-app");
const escaped = (text) => text.replace(/[.+^$()|[\]\\]/g, "\\$&");

/** File names only: `*` and `{a,b}`, which is all the web app uses. */
function matcher(pattern) {
  const source = pattern
    .split(/(\*|\{[^}]*\})/)
    .map((part) => {
      if (part === "*") return "[^/]*";
      if (!part.startsWith("{")) return escaped(part);
      return `(?:${part.slice(1, -1).split(",").map(escaped).join("|")})`;
    })
    .join("");
  return new RegExp(`^${source}$`);
}

function matches(pattern, importer) {
  const folder = path.posix.dirname(pattern);
  if (/[*{]/.test(folder))
    throw new Error(`import.meta.glob cannot search folders: ${pattern}`);
  const directory = folder.startsWith("/")
    ? path.join(web, folder)
    : path.resolve(path.dirname(importer), folder);
  const wanted = matcher(path.posix.basename(pattern));
  return fs
    .readdirSync(directory)
    .filter((name) => wanted.test(name))
    .sort()
    .map((name) => ({
      key: `${folder}/${name}`,
      file: path.join(directory, name),
    }));
}

module.exports = ({ template, types: t }) => {
  const url = template.expression(
    `require("react-native").Image.resolveAssetSource(require(FILE)).uri`,
  );
  const loaded = template.expression(`require(FILE)`);
  return {
    name: "import-glob",
    visitor: {
      Program(program, state) {
        if (!state.file.code.includes("import.meta.glob")) return;
        program.traverse({
          CallExpression(call) {
            if (!call.get("callee").matchesPattern("import.meta.glob")) return;
            const [pattern, options] = call
              .get("arguments")
              .map((argument) => argument.evaluate().value);
            if (typeof pattern !== "string" || options?.eager !== true)
              throw call.buildCodeFrameError(
                "Only an eager import.meta.glob of one pattern works here.",
              );
            const value = options.import === "default" ? url : loaded;
            call.replaceWith(
              t.objectExpression(
                matches(pattern, state.filename).map(({ key, file }) =>
                  t.objectProperty(
                    t.stringLiteral(key),
                    value({ FILE: t.stringLiteral(file) }),
                  ),
                ),
              ),
            );
          },
        });
      },
    },
  };
};
