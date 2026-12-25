/**
 * The web app's own pages. Its tab files, whose paths and names this app uses,
 * load them when a tab is drawn, and this app draws none of those tabs. Each
 * page would bring most of the web app into the bundle.
 */
function notDrawnHere(): never {
  throw new Error("This page of the web app is not part of this app");
}

export {
  notDrawnHere as DraftSurfaceProvider,
  notDrawnHere as EpicSurface,
  notDrawnHere as HistorySurface,
  notDrawnHere as HomeFocusView,
  notDrawnHere as LandingDraftSurface,
  notDrawnHere as SampleWorkspaceSurface,
  notDrawnHere as SettingsSurface,
};
