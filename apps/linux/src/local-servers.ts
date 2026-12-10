export interface LocalServer { id: string; name: string; baseUrl: string; models: string[]; connected: boolean }

/** Decision 0089: model servers that listen on well-known loopback ports. The Host only looks; it never starts, installs or downloads anything. */
const known: [string, string, string][] = [
  ["ollama", "Ollama", "http://127.0.0.1:11434/v1"],
  ["lmstudio", "LM Studio", "http://127.0.0.1:1234/v1"],
  ["llamacpp", "llama.cpp", "http://127.0.0.1:8080/v1"],
  ["llamacpp-router", "llama.cpp router", "http://127.0.0.1:9931/v1"],
  ["vllm", "vLLM", "http://127.0.0.1:8000/v1"],
  ["jan", "Jan", "http://127.0.0.1:1337/v1"],
];
const names = new Map(known.map(([id, name]) => [id, name]));
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const probeTimeoutMs = 1_000;

/** Tests replace the ports with `OPENOX_LOCAL_SERVER_PROBES="id=url;id=url"`, so a real server on the test computer never matters. Only loopback addresses are ever looked at. */
function probes() {
  const override = process.env.OPENOX_LOCAL_SERVER_PROBES;
  if (!override) return known;
  return override.split(";").flatMap(entry => {
    const [id, ...rest] = entry.split("=");
    return id && rest.length ? [[id, names.get(id) ?? id, rest.join("=")] as [string, string, string]] : [];
  }).filter(([, , base]) => { try { return loopback.has(new URL(base).hostname); } catch { return false; } });
}

const normal = (address: string) => address.replace(/\/+$/, "").toLowerCase();

async function listed(base: string): Promise<string[]> {
  const response = await fetch(`${base.replace(/\/+$/, "")}/models`, { signal: AbortSignal.timeout(probeTimeoutMs), redirect: "manual", headers: { accept: "application/json" } });
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return [];
  const body = await response.json().catch(() => undefined) as { data?: unknown } | undefined;
  if (!body || !Array.isArray(body.data)) return [];
  return body.data.flatMap(entry => entry && typeof (entry as { id?: unknown }).id === "string" && (entry as { id: string }).id.length <= 200 ? [(entry as { id: string }).id] : []).slice(0, 50);
}

export async function findLocalServers(connected: (baseUrl: string) => boolean): Promise<LocalServer[]> {
  const found = await Promise.all(probes().map(async ([id, name, baseUrl]) => {
    const models = await listed(baseUrl).catch(() => []);
    return models.length ? { id, name, baseUrl, models, connected: connected(normal(baseUrl)) } : undefined;
  }));
  return found.filter((server): server is LocalServer => !!server);
}

export { normal as normalAddress };
