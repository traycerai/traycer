// Stands in for `lucide-react`, whose names a page reads one by one.
const { iconFor } = require("./icons");
module.exports = new Proxy(
  { __esModule: true, createLucideIcon: (name) => iconFor(name) },
  {
    get: (target, name) =>
      typeof name !== "string" || name in target ? target[name] : iconFor(name),
  },
);
