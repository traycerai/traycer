/**
 * Why a host refuses an answer to a secret request (`chat.subscribe@1.70`). The
 * request stays open in each case.
 */

/** The host does not know its environment yet. The app asks again. */
export const SECRET_NOT_READY_CODE = "SECRET_NOT_READY";
/** The answer names another place than the one the host saves in now. */
export const SECRET_PLACE_CHANGED_CODE = "SECRET_PLACE_CHANGED";
/** An app below `1.70` sent a value to a host in an environment. */
export const SECRET_APP_OUTDATED_CODE = "SECRET_APP_OUTDATED";
