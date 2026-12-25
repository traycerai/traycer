/**
 * Keeps the app open when something fails after it has started, as a web page
 * stays open. A failure while the entry file loads still closes it, because
 * there is nothing to show yet.
 *
 * Metro's `require` reports a module that fails to load as fatal, which closes
 * the app. It stops doing that for good once reporting itself throws, so this
 * has it report one failure to a handler that does. From then on the error
 * reaches the code that asked for the module, and the error screen around it.
 * That has to wait until the entry file has loaded: Metro starts over after it.
 *
 * An error in a timer, or in code the phone calls back, has no such caller. It is
 * logged, and a development build also shows its red error screen.
 */
queueMicrotask(() => {
  const report = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error: unknown) => {
    throw error;
  });
  try {
    require("./stubs/fails-to-load");
  } catch {
    // Expected.
  } finally {
    ErrorUtils.setGlobalHandler(
      __DEV__ ? report : (error: unknown) => report(error, false),
    );
  }
});
