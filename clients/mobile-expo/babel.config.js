const preset = require.resolve("babel-preset-expo", {
  paths: [require.resolve("expo/package.json")],
});

const importGlob = require("./src/native/import-glob.cjs");
const pageDom = require("./src/ui/settings/agents/render/dom.cjs");

// Expo's preset reads TypeScript through the Flow plugin too, which rejects a
// `declare` field. Such a field only names a type, so it goes before that runs.
function dropDeclaredFields() {
  return {
    name: "drop-declared-fields",
    visitor: {
      Program(program, state) {
        if (!state.file.code.includes("declare ")) return;
        program.traverse({
          ClassProperty(field) {
            if (field.node.declare) field.remove();
          },
        });
      },
    },
  };
}

// Opening the database asks iOS for a search extension this app does not ship,
// which holds the first screen back by about 0.3 s on a simulator.
function noSqliteExtensions({ types: t }) {
  return {
    name: "no-sqlite-extensions",
    visitor: {
      VariableDeclarator(declared, state) {
        if (
          t.isIdentifier(declared.node.id, { name: "bundledExtensions" }) &&
          /expo-sqlite[\\/]build[\\/]SQLiteDatabase\.js$/.test(state.filename)
        )
          declared.get("init").replaceWith(t.objectExpression([]));
      },
    },
  };
}

module.exports = (api) => {
  api.cache(true);
  return {
    presets: [preset],
    plugins: [dropDeclaredFields, noSqliteExtensions, importGlob, pageDom],
  };
};
