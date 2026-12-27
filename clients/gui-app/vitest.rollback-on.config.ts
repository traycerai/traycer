import base, { APP_SOURCE, testPlugins } from "./vitest.config";
export default { ...base, plugins: testPlugins([APP_SOURCE]) };
