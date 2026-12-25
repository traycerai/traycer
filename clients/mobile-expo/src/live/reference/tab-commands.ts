/** The phone has no tab strip, so a command to it changes nothing. */
const nothing = (): undefined => undefined;
const ledger = Object.freeze({});

export const tabCommandCoordinator = new Proxy({}, { get: () => nothing });
export class TabCommandCoordinator {}
export const getTabCommandLedger = () => ledger;
export const getTabCommandCoordinatorDiagnostics = () => ledger;
export const subscribeToTabCommandLedger = () => nothing;
