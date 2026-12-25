/** This app sends no analytics. */
const nothing = () => undefined;
const posthog = {
  init: nothing,
  register: nothing,
  reset: nothing,
  identify: nothing,
  capture: nothing,
  get_distinct_id: nothing,
  get_property: nothing,
};
export default posthog;
