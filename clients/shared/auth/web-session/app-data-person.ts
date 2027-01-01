/**
 * The `localStorage` key that says whose app data this browser still holds, by
 * the person's id: written as soon as they are signed in, removed when the
 * clean-up after their sign-in is done.
 *
 * Any value, readable or not, means that a clean-up may be due. So the website
 * loads the app, which does it, before anyone is sent to the sign-in page.
 * Imports nothing: the website reads it before any of the app has loaded.
 */
export const APP_DATA_PERSON_KEY = "traycer-web-app-data-person";
