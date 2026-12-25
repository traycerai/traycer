/** Model routing, drawn as native pages over the reference's own draft and saves. */
const path = require("node:path");

module.exports = {
  /** By path under `clients/gui-app/src`, without the extension. */
  modules: {
    "components/settings/model-routing/routing-page": path.join(
      __dirname,
      "RoutingPage.tsx",
    ),
  },
};
