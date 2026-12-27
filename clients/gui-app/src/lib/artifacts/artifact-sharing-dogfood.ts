/**
 * THE DOGFOODING GATE FOR ARTIFACT SHARING: the app offers it in a staging
 * install and in a run from source, and nowhere else, until it is released.
 *
 * An exception to "No rollout switches" that the owner approved for artifact
 * sharing alone, so not a pattern to copy. It hides only the ways into sharing.
 * What readers of a shared artifact wrote still shows in every install.
 *
 * To release artifact sharing, delete this file and the uses the compiler then
 * names.
 */

let installEnvironment: string | null = null;

/**
 * Called once by each shell's entry, before the first render, with the
 * environment its build carries, which nothing can change in an installed app.
 */
export function setArtifactSharingDogfoodEnvironment(
  environment: string,
): void {
  installEnvironment = environment;
}

/** An environment this does not know, or none, offers nothing. */
export function isArtifactSharingDogfooded(): boolean {
  return installEnvironment === "staging" || installEnvironment === "dev";
}
