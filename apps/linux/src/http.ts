const jsonLimit = 1024 * 1024;

export class HTTPError extends Error {
  readonly status: number;
  /** A machine-readable cause the client turns into a plain message and a fix (for example model_missing, speech_unavailable). */
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code; }
}
/** Decision 0105: the replies the Host builds as JSON, the only ones it may compress (a file that happens to be JSON is sent as it is). */
export const builtJSON = new WeakSet<Response>();
export const json = (value: unknown, init: ResponseInit = {}) => {
  const response = Response.json(value, { ...init, headers: { "cache-control": "no-store", ...init.headers } });
  builtJSON.add(response);
  return response;
};

/** The segments of an API path as the Host dispatches on them: after `/api/`, empty segments dropped, each decoded. The relay's list decides on the same group, so no spelling gets a request
 * past a decision the Host would read differently. Throws on a malformed escape. */
export const apiParts = (pathname: string) => pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent);

export async function bodyBytes(request: Request | Response, limit: number, message = "Request is too large") {
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw new HTTPError(413, message);
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new HTTPError(413, message);
    }
    chunks.push(value);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
  return data;
}

export async function* bodyChunks(request: Request, limit: number, message: string) {
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw new HTTPError(413, message);
  if (!request.body) return;
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      size += value.length;
      if (size > limit) throw new HTTPError(413, message);
      yield value;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export async function payload<T>(request: Request, limit = jsonLimit): Promise<T> {
  const text = new TextDecoder().decode(await bodyBytes(request, limit));
  try { return JSON.parse(text || "{}") as T; } catch { throw new HTTPError(400, "Expected JSON"); }
}
