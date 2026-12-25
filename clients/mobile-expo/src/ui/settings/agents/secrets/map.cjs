/** Secrets' rows and forms, drawn natively over the reference's own page and writes. */
const path = require("node:path");

const at = "components/settings/secrets/";
const own = {
  "secrets-list-layout": "list.tsx",
  "secret-inline-editor": "AddSecret.tsx",
  "secret-row-replace-form": "ReplaceValue.tsx",
  "secret-inline-access-editor": "DomainLimits.tsx",
  "secret-inline-delete-panel": "RemoveSecret.tsx",
};

module.exports = {
  /** By path under `clients/gui-app/src`, without the extension. */
  modules: Object.fromEntries(
    Object.entries(own).map(([from, to]) => [
      `${at}${from}`,
      path.join(__dirname, to),
    ]),
  ),
};
