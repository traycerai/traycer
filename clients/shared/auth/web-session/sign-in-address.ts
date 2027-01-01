/**
 * The sign-in page's address on the website, carrying the page to come back to.
 *
 * The page reads `redirectTo` decoded once, and goes back only to a path on its
 * own site, so nothing is checked here. Imports nothing: the website asks for
 * this before any of the app has loaded.
 */
export function signInAddress(location: {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}): string {
  const back = location.pathname + location.search + location.hash;
  return `/login?redirectTo=${encodeURIComponent(back)}`;
}
