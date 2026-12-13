// Run by the capture tests (CAP-04e) in a process of its own with DEBUG=pw:browser, so that what the browser itself says it could not resolve can be read from stderr: one capture of the page given,
// and the page's text on stdout. It starts no Host.
import { capturePage } from "../../../../../../apps/linux/src/vm/capture";

const [root, page] = process.argv.slice(2);
const result = await capturePage({ root: root!, page: page!, width: 390, height: 844, fullPage: false, steps: [{ wait: 1500 }], signal: new AbortController().signal });
console.log(JSON.stringify({ text: result.text, notes: result.notes }));
