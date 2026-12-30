import { join } from "node:path";
import { ROOT, run } from "../../../lib.ts";

const client = ".agents/skills/test/protocol/client-host/";
const suites = [
  ".agents/skills/build/checks/cli/arguments", ".agents/skills/build/checks/ios/agent-packaging", ".agents/skills/build/checks/ios/template-cli", ".agents/skills/build/checks/ios/template-launch-safety", `${client}pairing/authorization`,
  ...["change-feed", "chat-approval", "children", "coding-ask", "combine", "combine-difference", "fast-open", "keep-awake", "linux-host", "linux-host-date-hints", "linux-host-history-skills", "linux-host-learned-skills",
    "linux-host-notification-preview", "linux-host-notifications", "linux-host-packs", "linux-host-repositories", "linux-host-uploads", "linux-host-voice-input", "model-choice", "model-connections",
    "model-sign-in", "model-status", "model-usage", "native-push", "offline-edits", "personal-initiative", "personal-learning", "phone-cards", "phone-core-text", "phone-host", "phone-when", "remote-relay", "run-limits", "run-signals", "send-while-working"].map(name => client + name),
];

const failed: string[] = [];
let tests = 0;
for (const suite of suites) {
  const path = `${suite}.test.ts`;
  if (!await Bun.file(join(ROOT, path)).exists()) throw new Error(`${path} is on the list, but isn't there.`);
  const begin = Date.now(), { code, stdout, stderr } = await run(["bun", "--no-env-file", "test", `./${path}`], { capture: true, allowFailure: true }), said = `${stdout}\n${stderr}`;
  const passed = Number(/^\s*(\d+) pass$/m.exec(said)?.[1] ?? 0);
  tests += passed;
  console.log(`${code ? "FAIL" : "PASS"} ${path} ${passed} tests, ${Math.round((Date.now() - begin) / 1_000)} s`);
  if (code || !passed) { failed.push(path); console.log(said.split("\n").filter(line => !line.startsWith("(pass)")).slice(0, 80).join("\n")); }
}
if (failed.length) throw new Error(`${failed.length} of ${suites.length} suites failed: ${failed.join(", ")}`);
console.log(`PASS ${suites.length} suites, ${tests} tests`);
