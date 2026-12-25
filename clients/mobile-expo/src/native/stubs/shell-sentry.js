// This build reports no crashes, so nothing leaves the phone to be approved.
module.exports = {
  __esModule: true,
  approveVisibleScreen: () => undefined,
  approvedBuildAndPhoneDetails: () => ({ tags: {}, contexts: {} }),
};
