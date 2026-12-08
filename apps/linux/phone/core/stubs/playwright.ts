const refuse = () => { throw new Error("A browser isn't available in the phone core"); };
export const chromium = { launch: refuse, launchPersistentContext: refuse, connectOverCDP: refuse, executablePath: () => "" };
export const firefox = chromium, webkit = chromium, devices = {}, errors = { TimeoutError: class extends Error {} };
export default { chromium, firefox, webkit, devices, errors };
