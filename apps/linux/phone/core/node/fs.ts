export * from "./fs-core";
import * as core from "./fs-core";
import * as promises from "./fs-promises";
export { promises };
export default { ...core, promises };
