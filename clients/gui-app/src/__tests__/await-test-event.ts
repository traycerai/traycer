import { clearTimeout, setTimeout } from "node:timers";

// Capture the watchdog clock before a test installs a fake application clock.
const startDeadline = setTimeout;
const cancelDeadline = clearTimeout;

export async function awaitTestEvent<T>(
  completion: Promise<T>,
  missing: string,
): Promise<T> {
  const expired = Promise.withResolvers<never>();
  const deadline = startDeadline(
    () => expired.reject(new Error(missing)),
    2_000,
  );
  try {
    return await Promise.race([completion, expired.promise]);
  } finally {
    cancelDeadline(deadline);
  }
}
