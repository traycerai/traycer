/**
 * Packages what a staging build needs to pass Google's Identity-Aware Proxy,
 * from the environment of `expo prebuild`: `TRAYCER_IAP_AUDIENCE` and
 * `TRAYCER_IAP_SA_KEY`. Without them the app packages an empty file, so a
 * rebuild in the same folder never keeps an earlier build's key.
 *
 * The key is a secret. It goes only into the generated, git-ignored `ios/`
 * folder, and no message here prints it or the parser's error, which quotes it.
 */
const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withDangerousMod,
  withXcodeProject,
} = require("expo/config-plugins");

const FILE = "traycer-iap.json";

function packagedIap(env) {
  const audience = (env.TRAYCER_IAP_AUDIENCE ?? "").trim();
  const key = (env.TRAYCER_IAP_SA_KEY ?? "").trim();
  if (audience === "") return { audience: "", key: null };
  if (key === "") {
    throw new Error(
      "TRAYCER_IAP_AUDIENCE is set, so this build also needs the service-account key in TRAYCER_IAP_SA_KEY.",
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(key);
  } catch {
    throw new Error(
      `TRAYCER_IAP_SA_KEY is not valid JSON (length ${key.length}).`,
    );
  }
  if (
    typeof parsed?.private_key !== "string" ||
    typeof parsed?.client_email !== "string"
  ) {
    throw new Error(
      "TRAYCER_IAP_SA_KEY is not a service-account key: it needs private_key and client_email.",
    );
  }
  return { audience, key };
}

module.exports = function withIapKey(config) {
  const written = withDangerousMod(config, [
    "ios",
    (result) => {
      const { platformProjectRoot, projectName } = result.modRequest;
      const file = path.join(platformProjectRoot, projectName, FILE);
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, JSON.stringify(packagedIap(process.env)), {
        mode: 0o600,
      });
      return result;
    },
  ]);
  return withXcodeProject(written, (result) => {
    const { projectName } = result.modRequest;
    IOSConfig.XcodeUtils.addResourceFileToGroup({
      filepath: path.join(projectName, FILE),
      groupName: projectName,
      isBuildFile: true,
      project: result.modResults,
    });
    return result;
  });
};
