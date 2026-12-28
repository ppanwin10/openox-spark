export * from "./fs-core";
import * as core from "./fs-core";
import * as promises from "./fs-promises";
/** Only asked where the Host looks after a computer (decision 0299). */
export const watch = () => { throw Object.assign(new Error("watch isn't available on iPhone"), { code: "ENOTSUP" }); };
export { promises };
export default { ...core, watch, promises };
