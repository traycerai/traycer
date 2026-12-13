const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// lib0's React Native entry expects an obsolete shim. Its browser entry uses
// the WebCrypto globals that src/runtime installs before the registry loads.
config.resolver.resolveRequest = (context, name, platform) => {
  if (name === "lib0/webcrypto") {
    return context.resolveRequest(
      {
        ...context,
        unstable_conditionNames: ["browser"],
        unstable_conditionsByPlatform: {},
      },
      name,
      platform,
    );
  }
  return context.resolveRequest(context, name, platform);
};
module.exports = config;
