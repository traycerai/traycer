const fail = () => {
  throw new Error("A web-only library was called in the native app.");
};
module.exports = new Proxy(
  { __esModule: true },
  { get: (target, name) => (name in target ? target[name] : fail) },
);
