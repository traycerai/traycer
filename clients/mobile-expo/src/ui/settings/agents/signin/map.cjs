/** Sign-in pieces of the reference's settings pages that a phone does its own way. */
const path = require("node:path");

const own = (name) => path.join(__dirname, name);
const panels = "components/settings/panels";

module.exports = {
  /** By path under `clients/gui-app/src`, without the extension. */
  modules: {
    [`${panels}/local-provider-sign-in-dialog`]: own(
      "LocalProviderSignInDialog.tsx",
    ),
    [`${panels}/code-paste-field`]: own("CodePasteField.tsx"),
  },
};
