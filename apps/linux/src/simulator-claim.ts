import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Whoever uses one of the test simulators holds this for as long as they do, also between its starts: a script, a test run, or the Host while it erases one. Throws where another has it. */
export function claimSimulator(device: string): () => void {
  const directory = join(tmpdir(), "ox-qa-tests");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${device.replace(/[^\w .-]/g, "_")}.lock`);
  for (;;) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      return () => { try { unlinkSync(path); } catch {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!staleClaim(path)) throw new Error(`${device} is already claimed by another QA run`);
      try { unlinkSync(path); } catch {}
    }
  }
}

function staleClaim(path: string): boolean {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); return false; }
      catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    }
    return Date.now() - statSync(path).mtimeMs > 60_000;
  } catch { return true; }
}
