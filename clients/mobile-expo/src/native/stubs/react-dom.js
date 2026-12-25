// Shared hooks flush a state change before they measure; nothing here measures the DOM.
exports.flushSync = (run) => run();
exports.unstable_batchedUpdates = (run, value) => run(value);
exports.createPortal = () => null;
exports.default = exports;
Object.defineProperty(exports, "__esModule", { value: true });
