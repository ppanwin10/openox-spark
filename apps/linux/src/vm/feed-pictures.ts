import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { feedPicturesEnabled } from "../config";
import { HTTPError } from "../http";
import { Approvals } from "./approvals";
import type { VMContext } from "./context";
import { allowsURL, resolvesPublic } from "./net";
import { inspectImage, isRaster, mimeTypeFor, prepareImage } from "./web/media";

const limit = 2 * 1024 * 1024;
const responseHeaders = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" };

async function publicImage(target: string, check?: (url: string) => Promise<void>, cancelled?: AbortSignal) {
  let current: URL;
  try { current = new URL(target); } catch { throw new HTTPError(400, "Invalid image URL"); }
  const timeout = AbortSignal.timeout(10_000), signal = cancelled ? AbortSignal.any([cancelled, timeout]) : timeout;
  for (let hops = 0; hops <= 3; hops++) {
    if (!allowsURL(current)) throw new HTTPError(403, "Only public images can be shown");
    await check?.(current.href);
    if (!await resolvesPublic(current)) throw new HTTPError(403, "Only public images can be shown");
    const response = await fetch(current, { redirect: "manual", credentials: "omit", signal, headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9", "user-agent": "Mozilla/5.0 OpenOx" } });
    if (response.status >= 300 && response.status <= 399 && response.headers.get("location")) {
      await response.body?.cancel().catch(() => {});
      current = new URL(response.headers.get("location")!, current);
      continue;
    }
    const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!response.ok || !/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) { await response.body?.cancel().catch(() => {}); throw new HTTPError(415, "Not a supported image"); }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > limit) throw new HTTPError(413, "Image too large");
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), type };
  }
  throw new HTTPError(508, "Too many redirects");
}

export async function productImage(target: string) {
  const { bytes, type } = await publicImage(target);
  return new Response(bytes, { headers: { ...responseHeaders, "content-type": type, "cache-control": "private, max-age=3600" } });
}

export function pictureViewer(context: VMContext, request: Request, owner?: string) {
  return owner && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request)
    ? JSON.stringify([context.settings().profile.id, owner, context.contentEpoch?.() ?? 0]) : null;
}

export async function feedPicture(context: VMContext, request: Request, owner: string | undefined, id: string, slot: string) {
  const proof = request.headers.get("x-openox-feed-picture"), ref = proof?.split(".")[0];
  if (!ref || !/^[a-f0-9]{64}$/.test(ref) || !/^(file|[012])$/.test(slot) || proof !== `${ref}.${slot}` || new URL(request.url).search) {
    throw new HTTPError(400, "Choose one picture from the post.");
  }
  const profile = context.profile(), policy = Approvals.for(context.paths.state);
  const reviewed = async () => {
    if (slot === "file") await profile.syncLibrary();
    const viewer = pictureViewer(context, request, owner);
    if (!viewer || !owner || !feedPicturesEnabled() || !await context.ownerActive?.(owner)) throw new HTTPError(403, "Reopen the paired workspace.");
    if (request.signal.aborted || context.contentBlocked?.() || context.profile() !== profile ||
        request.headers.get("x-openox-content-epoch") !== String(context.contentEpoch?.() ?? 0)) throw new HTTPError(409, "The workspace changed.");
    return profile.discovery.picture(id, viewer, ref);
  };
  const { local, images } = await reviewed();
  let policyRevision: number | undefined;
  const check = async (url: string) => {
    if (policyRevision !== undefined) await reviewed();
    if (!await policy.allowsFeedPicture(url)) throw new HTTPError(403, "This picture requires additional permission.");
    policyRevision ??= policy.revision;
    if (policyRevision !== policy.revision) throw new HTTPError(409, "Permissions changed.");
  };
  let bytes: Uint8Array, type: string;
  if (slot === "file") {
    if (!local) throw new HTTPError(404, "The original image is unavailable.");
    if (local.size > limit) throw new HTTPError(413, "Image too large");
    type = mimeTypeFor(local.path);
    bytes = await local.read();
  } else {
    const source = images[Number(slot)];
    if (!source) throw new HTTPError(404, "This post has no such picture.");
    ({ bytes, type } = await publicImage(source, check, request.signal));
  }
  const info = inspectImage(bytes);
  if (!isRaster(info) || info.mimeType !== type) throw new HTTPError(415, "Not a supported image");
  if (info.width * info.height > 16_000_000) throw new HTTPError(413, "Image too large");
  const picture = await prepareImage(bytes, info);
  if (picture.data.byteLength > 8 * 1024 * 1024) throw new HTTPError(413, "Preview too large");
  await reviewed();
  if (policyRevision !== undefined && (await policy.current()).revision !== policyRevision) throw new HTTPError(409, "Permissions changed.");
  return new Response(new Uint8Array(picture.data), { headers: { ...responseHeaders, "content-type": picture.mimeType, "cache-control": "private, no-store",
    "x-openox-feed-picture": proof } });
}
