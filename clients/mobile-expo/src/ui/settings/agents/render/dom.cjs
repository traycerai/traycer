/**
 * Babel plugin for the reference app's `components` and `hooks`: the browser
 * names they read come from `dom.ts`. React Native has some of these names
 * itself, and its observers throw on anything but its own nodes.
 */
const path = require("node:path");

const source = path.join(__dirname, "dom.ts");
const names = new Set([
  "document",
  "getComputedStyle",
  "matchMedia",
  "Element",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "IntersectionObserver",
  "MutationObserver",
  "Node",
  "ResizeObserver",
  "SVGElement",
]);
const mentions = new RegExp(`\\b(?:${[...names].join("|")})\\b`);
const roots = new Set(["window", "globalThis"]);

const covers = (file) =>
  /[\\/]gui-app[\\/]src[\\/](?:components|hooks)[\\/]/.test(file);

module.exports = ({ types: t }) => ({
  name: "page-dom",
  visitor: {
    Program(program, state) {
      if (!covers(state.filename ?? "") || !mentions.test(state.file.code))
        return;
      const local = new Map();
      const standIn = (name) => {
        const held =
          local.get(name) ?? program.scope.generateUidIdentifier(name);
        local.set(name, held);
        return t.cloneNode(held);
      };
      const free = (reference, name) =>
        !reference.scope.hasBinding(name, true) &&
        !reference.findParent(
          (above) => above.isTSType() || above.isTSTypeParameterInstantiation(),
        );
      program.traverse({
        MemberExpression(member) {
          const { object, property, computed } = member.node;
          if (
            !computed &&
            t.isIdentifier(object) &&
            roots.has(object.name) &&
            t.isIdentifier(property) &&
            names.has(property.name) &&
            free(member, object.name)
          )
            member.replaceWith(standIn(property.name));
        },
        Identifier(name) {
          if (
            names.has(name.node.name) &&
            name.isReferencedIdentifier() &&
            free(name, name.node.name)
          )
            name.replaceWith(standIn(name.node.name));
        },
      });
      if (local.size === 0) return;
      program.unshiftContainer(
        "body",
        t.importDeclaration(
          [...local].map(([name, held]) =>
            t.importSpecifier(held, t.identifier(name)),
          ),
          t.stringLiteral(source),
        ),
      );
    },
  },
});
module.exports.covers = covers;
