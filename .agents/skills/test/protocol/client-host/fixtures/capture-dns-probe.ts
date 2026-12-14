// Run by the capture tests (CAP-04e, 04f, 04g, 04h) in a process of its own with DEBUG=pw:browser, so that what the browser itself says (a name it could not resolve) can be read from stderr: one capture of the page given
// (with the steps given as JSON, or one wait of 1.5 s), and the page's text and the capture's notes on stdout. It starts no Host.
import { capturePage } from "../../../../../../apps/linux/src/vm/capture";

const [root, page, steps] = process.argv.slice(2);
const result = await capturePage({ root: root!, page: page!, width: 390, height: 844, fullPage: false, steps: steps ? JSON.parse(steps) : [{ wait: 1500 }], signal: new AbortController().signal });
console.log(JSON.stringify({ text: result.text, notes: result.notes }));
