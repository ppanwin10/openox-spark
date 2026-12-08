export const pathToFileURL = (path: string) => new URL(`file://${encodeURI(path)}`);
export const fileURLToPath = (url: string | URL) => decodeURIComponent(new URL(String(url)).pathname);
export const domainToASCII = (domain: string) => { try { return new URL(`http://${domain}`).hostname; } catch { return ""; } };
export const domainToUnicode = (domain: string) => domain;
export { URL, URLSearchParams };
const URL = globalThis.URL, URLSearchParams = globalThis.URLSearchParams;
export default { pathToFileURL, fileURLToPath, domainToASCII, domainToUnicode, URL, URLSearchParams };
