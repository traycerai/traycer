// Apart from `hosted-sign-in.ts`, so that a link helper can ask without loading
// the sign-out cleanup and, through it, the stores that import the helper back.
let hosted = false;

/**
 * PRODUCT signal: "does this page share its address with the sign-in page?"
 * True only for the website on its own address, where signing in is a visit to
 * `/login` and the two pages share one stored sign-in. Set once by that
 * bundle's entry before the first render. A contributor's copy of the website
 * has no `/login` beside it and signs in with a device code, as every other
 * shell does.
 */
export function setHostedSignIn(value: boolean): void {
  hosted = value;
}

export function hostedSignIn(): boolean {
  return hosted;
}
