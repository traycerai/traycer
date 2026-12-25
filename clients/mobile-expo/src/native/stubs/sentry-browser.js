const nothing = () => undefined;
module.exports = {
  __esModule: true,
  addBreadcrumb: nothing,
  captureException: nothing,
  captureMessage: nothing,
  flush: () => Promise.resolve(true),
  getClient: nothing,
  getCurrentScope: () => new Proxy({}, { get: () => nothing }),
  init: nothing,
  isInitialized: () => false,
  registerWebWorker: nothing,
  webWorkerIntegration: () => ({ addWorker: nothing }),
  withScope: nothing,
};
