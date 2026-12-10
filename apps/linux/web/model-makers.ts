/** Decision 0091: who made a model. The connection is the way in (GitHub Copilot, OpenRouter), the maker made the model (Anthropic, OpenAI), the model has its own name.
 * A maker is read from a gateway's "Maker: Name" model names or its `maker/model` ids, or told from the model's name by a small table; a model none of these
 * know has no maker, never a guessed one. */
const aliases: Record<string, string> = {
  anthropic: "Anthropic", openai: "OpenAI", google: "Google", xai: "xAI", "x-ai": "xAI", spacexai: "xAI", moonshotai: "Moonshot AI", moonshot: "Moonshot AI",
  microsoft: "Microsoft", meta: "Meta", "meta-llama": "Meta", "meta-models": "Meta", mistral: "Mistral AI", mistralai: "Mistral AI", deepseek: "DeepSeek", "deepseek-ai": "DeepSeek",
  qwen: "Alibaba", alibaba: "Alibaba", zai: "Z.ai", "z-ai": "Z.ai", "zai-org": "Z.ai", "z.ai": "Z.ai", minimax: "MiniMax", minimaxai: "MiniMax", nvidia: "NVIDIA",
  cohere: "Cohere", amazon: "Amazon", bytedance: "ByteDance", "bytedance-seed": "ByteDance", perplexity: "Perplexity", stepfun: "StepFun", "stepfun-ai": "StepFun",
  xiaomi: "Xiaomi", xiaomimimo: "Xiaomi", tencent: "Tencent", ibm: "IBM", "ibm-granite": "IBM", liquid: "Liquid AI", liquidai: "Liquid AI",
};
const byName: [RegExp, string][] = [
  [/^claude/i, "Anthropic"], [/^(gpt|chatgpt|codex|davinci|o\d(?![a-z]))/i, "OpenAI"], [/^(gemini|gemma|learnlm)/i, "Google"], [/^grok/i, "xAI"], [/^kimi/i, "Moonshot AI"],
  [/^(mai-|phi[-\d])/i, "Microsoft"], [/^llama/i, "Meta"], [/^(mistral|mixtral|codestral|ministral|devstral|magistral|pixtral)/i, "Mistral AI"], [/^deepseek/i, "DeepSeek"],
  [/^(qwen|qwq)/i, "Alibaba"], [/^glm/i, "Z.ai"], [/^minimax/i, "MiniMax"], [/^(command|aya)\b/i, "Cohere"], [/^nemotron/i, "NVIDIA"],
];
/** Gateways whose model ids start with the maker (`anthropic/claude-…`); another provider's slash is just part of the id (Fireworks' `accounts/…`). */
const gateways = new Set(["openrouter", "vercel-ai-gateway", "huggingface", "together", "baseten", "nvidia", "groq"]);
const prefix = /^([^:\n]{2,40}):\s+(\S.*)$/;

const key = (text: string) => text.toLowerCase().replace(/\s+/g, "");
const titled = (slug: string) => slug.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, letter => letter.toUpperCase());

type Named = { id: string; name: string };

/** The model's own name: a gateway's "Maker: Name" loses the maker, which has its own heading. */
export function plainName(providerId: string, model: Named) {
  return gateways.has(providerId) ? prefix.exec(model.name)?.[2] ?? model.name : model.name;
}

/** The maker of a model, or null when nothing says. */
export function makerOf(providerId: string, model: Named): string | null {
  const id = model.id.replace(/^~/, "");
  const slug = id.includes("/") ? id.slice(0, id.indexOf("/")) : "";
  if (gateways.has(providerId)) {
    const said = prefix.exec(model.name)?.[1];
    if (said) return aliases[key(said)] ?? said;
  }
  if (slug && (gateways.has(providerId) || aliases[key(slug)])) return aliases[key(slug)] ?? titled(slug);
  const own = plainName(providerId, model);
  for (const [pattern, maker] of byName) if (pattern.test(own) || pattern.test(id)) return maker;
  return null;
}
