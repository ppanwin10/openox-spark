import { api, APIError, ask, formDialog, getContentEpoch, toast } from "./client";
import { h } from "./dom";
import { t } from "./i18n";

type Document = { path: string; exists: boolean; text: string | null; revision: string };
const route = "/api/identity/document";
function checked(doc: Document) {
  if (!doc || doc.path !== "Identity.md" || typeof doc.exists !== "boolean"
    || (doc.exists ? typeof doc.text !== "string" || doc.text.length > 8_000 || !/^[a-f0-9]{64}$/.test(doc.revision)
      : doc.text !== null || doc.revision !== "missing")) throw new Error(t("personalDataInvalid"));
  return doc;
}
const read = async () => checked(await api<Document>(route, { signal: AbortSignal.timeout(10_000) }));

export function showOriginal(field: HTMLTextAreaElement, source: string) {
  field.value = source;
  field.setSelectionRange(0, 0);
  field.scrollTop = 0;
  return field.value;
}

export function originalLineEndings(source: string | null, value: string) {
  const crlf = source?.includes("\r\n") && !/[\r\n]/.test(source.replaceAll("\r\n", ""));
  return crlf ? value.replaceAll("\n", "\r\n") : value;
}

export async function originalMatches(text: string, revision: string) {
  if (!crypto.subtle) throw new Error(t("documentSecure"));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return revision === Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function editIdentityDocument(opener: HTMLButtonElement) {
  if (opener.disabled) return;
  const epoch = getContentEpoch(), here = () => opener.isConnected && getContentEpoch() === epoch;
  opener.disabled = true;
  try {
    const source = await read();
    if (!here()) return;
    const text = h("textarea", { className: "field", rows: 8, maxlength: 8_000, "aria-label": "Identity.md", "data-testid": "muse-identity-document-text",
      placeholder: t("identityDocumentPlaceholder"), spellcheck: "false" });
    text.value = source.text ?? "";
    const baseline = text.value;
    const saved = await formDialog({ title: "Identity.md", testID: "muse-identity-document", message: t("identityDocumentHelp"), protectDraft: true,
      content: h("div", { className: "stack" }, h("label", { className: "stack" }, h("span", { className: "label" }, t("identityDocumentDescription")), text),
        h("p", { className: "muted small" }, t(source.exists ? "identityDocumentExisting" : "identityDocumentMissing"))), submit: async () => {
        if (text.value === baseline) return;
        const draft = originalLineEndings(source.text, text.value);
        if (!draft && await ask({ title: t("identityDocumentClear"), message: t("identityDocumentClearBody"), confirm: t("identityDocumentClear"),
          testID: "identity-document-clear", destructive: true }) !== "confirm") throw new Error(t("identityDocumentNotCleared"));
        if (!here()) throw new Error(t("museIdentityUnavailable"));
        try {
          const result = checked(await api<Document>(route, { method: "PUT", json: { text: draft, expectedSourceRevision: source.revision } }));
          if (result.text !== draft) throw new Error(t("personalDataInvalid"));
        } catch (failure) {
          if (failure instanceof APIError && failure.status === 409) throw new Error(t("identityDocumentConflict"));
          if (failure instanceof APIError && failure.status < 500) throw failure;
          if (here() && await read().then(doc => doc.exists && doc.text === draft).catch(() => false)) return;
          throw new Error(t("identityDocumentUnknown"));
        }
      } });
    if (saved && text.value !== baseline && here()) toast(t("saved"));
  } finally { if (opener.isConnected) { opener.disabled = false; opener.focus(); } }
}
