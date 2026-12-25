/**
 * Babel plugin for the parts of the reference app's provider tabs that are laid
 * out for a wide window. Everything else in those files runs as it is. A build
 * fails when a listed part is no longer there, so none goes missing unseen.
 */
const path = require("node:path");

const panels = path.join(
  __dirname,
  "../../../../../../gui-app/src/components/settings/panels",
);

/**
 * By file: `swap` draws this app's component in place of the file's own, with
 * the same props. `place` gives a component's grid cell its classes, which only
 * its first element names. `classes` changes one whole class string.
 */
const parts = {
  "provider-cli-candidates-section.tsx": {
    swap: {},
    place: { RowStatusLine: "col-span-3 col-start-2" },
    classes: {
      "grid grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,0.2fr)_2.25rem]":
        "grid grid-cols-[2.25rem_minmax(0,1fr)_5.5rem_2.75rem]",
    },
  },
  "provider-mcp-tab.tsx": {
    swap: { ServerRowActions: "McpServerActions" },
    place: {},
    classes: {
      "flex min-w-0 flex-1 items-center gap-2 text-left":
        "flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left",
    },
  },
};

const partsOf = (file) =>
  file && path.dirname(file) === panels
    ? parts[path.basename(file)]
    : undefined;

module.exports = ({ types: t }) => ({
  name: "provider-parts",
  visitor: {
    Program(program, state) {
      const wanted = partsOf(state.filename);
      if (wanted === undefined) return;
      const missing = new Set(
        Object.values(wanted).flatMap((names) => Object.keys(names)),
      );
      for (const [name, file] of Object.entries(wanted.swap)) {
        const references = program.scope.getBinding(name)?.referencePaths ?? [];
        if (references.length === 0) continue;
        missing.delete(name);
        const held = program.scope.generateUidIdentifier(`Phone${name}`);
        for (const reference of references)
          reference.replaceWith(
            reference.isJSXIdentifier()
              ? t.jsxIdentifier(held.name)
              : t.cloneNode(held),
          );
        program.unshiftContainer(
          "body",
          t.importDeclaration(
            [t.importSpecifier(held, t.identifier(file))],
            t.stringLiteral(path.join(__dirname, `${file}.tsx`)),
          ),
        );
      }
      program.traverse({
        JSXOpeningElement({ node }) {
          const { name } = node;
          if (
            !t.isJSXIdentifier(name) ||
            !Object.hasOwn(wanted.place, name.name)
          )
            return;
          missing.delete(name.name);
          node.attributes.push(
            t.jsxAttribute(
              t.jsxIdentifier("className"),
              t.stringLiteral(wanted.place[name.name]),
            ),
          );
        },
        StringLiteral({ node }) {
          if (!Object.hasOwn(wanted.classes, node.value)) return;
          missing.delete(node.value);
          node.value = wanted.classes[node.value];
          delete node.extra;
        },
      });
      if (missing.size > 0)
        throw program.buildCodeFrameError(
          `providers/parts.cjs changes parts this file no longer has: ${[...missing].join(", ")}`,
        );
    },
  },
});
module.exports.covers = (file) => partsOf(file) !== undefined;
