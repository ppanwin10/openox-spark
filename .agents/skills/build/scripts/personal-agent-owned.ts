const personalAgentOwned = [
  "apps/linux/",
  "apps/native/",
  "packages/agent/",
  ".agents/skills/evals/",
  ".agents/skills/test/protocol/",
  ".agents/skills/build/renderers/pele/",
];

export function isPersonalAgentOwned(path: string) {
  return personalAgentOwned.some(prefix => path.startsWith(prefix));
}
