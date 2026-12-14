// Run by the render tests (RO-02, RO-06) in a process of its own with DEBUG=pw:browser, so that what the browser itself says (a name it could not resolve, a program it would not start) can be read from stderr: one render of the
// page given (the gate is whatever the environment says), and the picture's height on stdout. It starts no Host. The browser says the second kind of thing only when it is asked to log, which is added to its launch here, in this process only.
import { readFile } from "node:fs/promises";
import { chromium } from "../../../../../../apps/linux/node_modules/playwright-core";
import { render } from "../../../../../../apps/linux/src/vm/file-tools";

const launch = chromium.launch.bind(chromium);
chromium.launch = options => launch({ ...options, args: [...options?.args ?? [], "--enable-logging=stderr"] });

const html = await readFile(process.argv[2]!, "utf8");
const png = await render(html, "png");
console.log(JSON.stringify({ height: new DataView(png.buffer, png.byteOffset, png.byteLength).getUint32(20) }));
