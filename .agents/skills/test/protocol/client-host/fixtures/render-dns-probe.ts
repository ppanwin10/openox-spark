// Run by the render tests (RO-02) in a process of its own with DEBUG=pw:browser, so that what the browser itself says it could not resolve can be read from stderr: one render of the page given (the gate is
// whatever the environment says), and the picture's height on stdout. It starts no Host.
import { readFile } from "node:fs/promises";
import { render } from "../../../../../../apps/linux/src/vm/file-tools";

const html = await readFile(process.argv[2]!, "utf8");
const png = await render(html, "png");
console.log(JSON.stringify({ height: new DataView(png.buffer, png.byteOffset, png.byteLength).getUint32(20) }));
