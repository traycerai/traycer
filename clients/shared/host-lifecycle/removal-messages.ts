// The desktop bridge accepts only these fixed answers from removal commands.
export const removalRetry =
  "Couldn't confirm that Traycer stopped. Try removing it again.";
export const removalRestart =
  "Traycer keeps crashing and can't be removed yet. Save your work, restart this computer, then try again.";
export const stalledRestart =
  "Traycer didn't stop within 10 seconds. Save your work, restart this computer, then try removing Traycer again.";
export const macServiceChoice =
  "Traycer can't finish removal and keep the service while the host isn't responding. If you also want to remove the service, save your work and warn everyone first. In a terminal outside Traycer, run 'traycer host service uninstall'. This can end running work. Then run 'traycer host uninstall --all'.";

function serviceAdvice(command: string, retry: string) {
  const steps = ` and warn everyone first. In a terminal outside Traycer, run '${command}'. This can end running work. ${retry}`;
  return {
    older: "Traycer keeps crashing. Save your work" + steps,
    stalled:
      "Traycer didn't stop within 10 seconds. Try removing it again. If that doesn't work, save your work" +
      steps,
  };
}

export const serviceRecovery = {
  settings: serviceAdvice(
    "traycer host service uninstall",
    "Then try removing Traycer again.",
  ),
  full: serviceAdvice(
    "traycer host service uninstall",
    "Then run 'traycer host uninstall --all'.",
  ),
  plain: serviceAdvice(
    "traycer host stop",
    "Then run 'traycer host uninstall'.",
  ),
};

const knownAdvice = new Set([
  removalRetry,
  removalRestart,
  stalledRestart,
  macServiceChoice,
  ...Object.values(serviceRecovery).flatMap(({ older, stalled }) => [
    older,
    stalled,
  ]),
]);

export function isRemovalAdvice(value: unknown): value is string {
  return typeof value === "string" && knownAdvice.has(value);
}
