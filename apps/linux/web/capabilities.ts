import { api, ask, failed, formDialog, menu, relativeTime, sheet, toast, type MenuItem } from "./client";
import { h, icon, type IconName } from "./dom";
import { runsOn } from "./always-on";
import { markdown } from "./markdown";
import { hostText, locale, region, t, type StringKey } from "./i18n";

export type ServiceRow = { id: string; kind: string; domain: string; name: string; description?: string; faviconUrl?: string | null; repository: string;
  available: boolean; unavailableReason?: string; supportsLogin: boolean; alwaysApproved: string[] };
export type RepositoryRow = { id: string; name: string; kind: "bundled" | "local" | "git"; url: string | null; enabled: boolean; syncedAt: number | string | null;
  commit: string | null; error: string | null; services: number; skills: number };
export type SecretRow = { key: string; name: string; fields: string[]; available: boolean; id?: string | null; revision?: number };
export type Recurrence = Record<string, unknown> & { kind?: string; type?: string };
export type ScheduleRow = { id: string; name: string; prompt: string; recurrence: Recurrence | string; summary?: string; state: string; nextFireAt: number | string | null; lastRunAt: number | string | null;
  lastOutcome: string | { outcome?: string; kind?: string; status?: string } | null; lastError?: string | null; conversationId: number | string | null; condition?: string | null; deadline?: number | string | null;
  goal?: import("@openox/agent/linux").GoalTaskBinding; lastReport?: import("@openox/agent/linux").GoalRunReport | null;
  limits?: { requests: number; milliseconds: number }; modelAvailable?: boolean; runs?: (Omit<import("./follow-ups").Look, "at"> & { at: number | string; asleepAt?: number | string })[];
  phase?: "live" | "paused" | "ended"; endedAt?: number | null; space?: object; /** Decision 0308: it only waits until the computer is free. */ waitsForComputer?: true;
  authorization?: { description: string; operations: string[]; approvedAt: number; revokedAt: number | null };
  followThrough?: { blocked: string | null; computer: boolean; finishing: boolean; unseen?: { why: string } | null; asked?: { app: string; text: string; key: string };
    desktopCheck?: import("@openox/agent/linux").DesktopCheck }; renewable?: boolean };
export interface PageHost { main: HTMLElement; topbar(title: string, ...actions: (Node | null)[]): HTMLElement; openPage(id: string): void; draftChat(text: string): void; route(): string }

const time = (value: number | string | null | undefined) => {
  if (value === null || value === undefined) return null;
  const milliseconds = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
};
const when = (value: number | string | null | undefined, timeZone?: unknown) => {
  const milliseconds = time(value);
  if (milliseconds === null) return "";
  const date = new Date(milliseconds), now = Date.now(), zone = typeof timeZone === "string" && timeZone ? { timeZone } : {};
  if (milliseconds <= now) return relativeTime(milliseconds) || date.toLocaleString(region(), zone);
  return date.toLocaleString(region(), milliseconds - now < 6 * 86_400_000 ? { weekday: "short", hour: "numeric", minute: "2-digit", ...zone }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }), ...zone });
};
const hue = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
export const avatar = (name: string, domain: string, small = false) => h("span", { className: `avatar${small ? " small" : ""}`, style: `--avatar-hue: ${hue(domain)}` }, (name || domain).trim().charAt(0).toUpperCase());
const repositoryLabel = (id: string, repositories: RepositoryRow[]) => id === "bundled" ? t("builtIn") : id === "local" ? t("localRepository")
  : repositories.find(repository => repository.id === id)?.name ?? id;
const emptyRow = (text: string, testID: string) => h("div", { className: "row" }, h("span", { className: "muted", "data-testid": testID }, text));
const more = (label: string, testID: string, items: () => MenuItem[]) => h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${label}`, title: t("moreOptions"),
  "aria-haspopup": "menu", "data-testid": testID, onclick: (event: Event) => menu(event.currentTarget as HTMLElement, items()) }, icon("more"));
const loading = (context: PageHost, title: string) => {
  context.main.replaceChildren(context.topbar(title), h("div", { className: "page" }, h("div", { className: "page-loading" }, h("span", { className: "spinner", "aria-hidden": "true" }))));
};
const failure = (context: PageHost, title: string, error: unknown) => {
  context.main.replaceChildren(context.topbar(title), h("div", { className: "page" }, h("p", { className: "form-error", role: "alert" }, error instanceof Error ? error.message : String(error))));
};

export function connectRepositoryForm(refresh: () => void) {
  const url = h("input", { className: "field", type: "url", placeholder: t("repositoryURL"), inputmode: "url", autocapitalize: "off", spellcheck: "false",
    "aria-label": t("connectRepository"), required: true, "data-testid": "repository-url" });
  return h("form", { className: "row form-row", onsubmit: async (event: Event) => {
    event.preventDefault();
    const button = (event.target as HTMLFormElement).querySelector("button")!;
    button.disabled = true;
    await api("/api/repositories", { method: "POST", json: { url: url.value.trim() } }).then(() => { toast(t("synced")); refresh(); }, failed);
    button.disabled = false;
  } }, h("div", { className: "label" }, t("connectRepository")), url, h("button", { type: "submit", className: "button secondary", "data-testid": "repository-connect" }, t("connect")));
}

export function serviceRow(service: ServiceRow, repositories: RepositoryRow[], handlers: { openPage(id: string): void; refresh(): void; open?(domain: string): void }) {
  const actions = service.available ? [
    service.supportsLogin ? h("button", { type: "button", className: "button secondary small", "data-testid": `sign-in-${service.domain}`, onclick: async (event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      await api<{ page: { id: string } }>(`/api/services/${encodeURIComponent(service.domain)}/login`, { method: "POST" }).then(({ page }) => handlers.openPage(page.id), failed);
      button.disabled = false;
    } }, t("signIn")) : null,
    service.alwaysApproved.length ? h("button", { type: "button", className: "button secondary small", title: t("alwaysApprovedCount", { count: service.alwaysApproved.length }), onclick: async () => {
      await api(`/api/services/${encodeURIComponent(service.domain)}/approvals`, { method: "DELETE" }).then(() => { toast(t("approvalsReset")); handlers.refresh(); }, failed);
    } }, t("resetApprovals")) : null,
  ].filter(Boolean) : [];
  const body = [avatar(service.name, service.domain),
    h("div", { className: "row-text" },
      h("div", { className: "row-heading" }, h("span", { className: "row-name" }, service.name), h("span", { className: "tag subtle" }, repositoryLabel(service.repository, repositories))),
      h("div", { className: "muted small" }, service.domain),
      service.available ? (service.description ? h("div", { className: "muted small clamp" }, service.description) : null)
        : h("div", { className: "muted small" }, service.unavailableReason ?? t("unavailableServices")))];
  const open = handlers.open && service.available ? handlers.open : null;
  return h("div", { className: `row service-row${service.available ? "" : " unavailable"}`, "data-testid": "service-row", "data-domain": service.domain },
    open ? h("button", { type: "button", className: "service-open", "aria-label": service.name, "data-testid": "service-open", onclick: () => open(service.domain) }, ...body) : h("div", { className: "service-open" }, ...body),
    actions.length ? h("div", { className: "row-actions" }, ...actions) : null,
    open ? h("span", { className: "chevron", "aria-hidden": "true" }, icon("chevron", 16)) : null);
}

type ServicePreview = { token: string; kind: string; domain: string; name: string; description: string; actions: string[]; exists: boolean };

export async function importServiceFile(file: File) {
  let preview: ServicePreview;
  try { preview = await api<ServicePreview>("/api/service-imports", { method: "POST", body: file }); }
  catch (error) { toast(t("importServiceFailed", { reason: hostText(error instanceof Error ? error.message : String(error)) }), "error"); return undefined; }
  let installed: string | undefined, pending: Promise<string> | undefined;
  await formDialog({ title: t("importService"), testID: "service-import-dialog", confirm: preview.exists ? t("replaceService") : t("addService"),
    content: h("div", { className: "import-summary", "data-testid": "service-import-summary" },
      h("div", { className: "import-service" }, avatar(preview.name, preview.domain), h("div", {}, h("p", { className: "import-title" }, preview.name), h("p", { className: "import-meta" }, preview.domain))),
      preview.description ? h("p", {}, preview.description) : null,
      preview.actions.length ? h("div", { className: "import-note" }, h("strong", {}, t("serviceActions")), ...preview.actions.map(label => h("p", {}, label))) : null,
      h("p", { className: "import-meta" }, t("importServiceNote")),
      preview.exists ? h("div", { className: "import-note warning" }, h("p", {}, t("importServiceReplaceNote"))) : null),
    submit: async () => {
      pending = api<{ domain: string }>(`/api/service-imports/${preview.token}`, { method: "POST", json: { replace: preview.exists } }).then(result => result.domain);
      installed = await pending;
    } });
  if (installed === undefined && pending) installed = await pending.catch(() => undefined);
  if (installed === undefined) { void api(`/api/service-imports/${preview.token}`, { method: "DELETE" }).catch(() => {}); return undefined; }
  toast(t("serviceImported"));
  return installed;
}

export function repositoryRow(repository: RepositoryRow, refresh: () => void) {
  const name = repository.kind === "git" ? repository.name : repositoryLabel(repository.id, []);
  const synced = time(repository.syncedAt);
  const detail = repository.error ?? (repository.kind === "git" ? (synced ? t("syncedAt", { time: relativeTime(synced) }) : t("neverSynced"))
    : repository.kind === "bundled" ? t("includedWithOx") : t("editableOnHost"));
  const call = (path: string, init: RequestInit & { json?: unknown }, done?: string) => api(path, init).then(() => { if (done) toast(done); refresh(); }, failed);
  const base = `/api/repositories/${encodeURIComponent(repository.id)}`;
  return h("div", { className: "row repository-row", "data-testid": "repository-row" },
    h("div", { className: "row-text" },
      h("div", { className: "row-heading" }, h("span", { className: "row-name" }, name),
        repository.enabled ? null : h("span", { className: "tag muted-tag" }, t("disabled"))),
      repository.url ? h("div", { className: "muted small mono" }, repository.url) : null,
      h("div", { className: `small ${repository.error ? "error-text" : "muted"}` }, [t("servicesCount", { count: repository.services }), t("skillsCount", { count: repository.skills }), detail].filter(Boolean).join(" · "))),
    repository.kind === "local" ? null : h("div", { className: "row-actions" }, more(name, "repository-menu", () => [
      ...(repository.kind === "git" ? [{ label: t("sync"), icon: "reload", testID: "repository-sync", run: () => void call(`${base}/sync`, { method: "POST" }, t("synced")) }] : []),
      { label: repository.enabled ? t("disable") : t("enable"), icon: repository.enabled ? "pause" : "play", testID: "repository-toggle", run: () => void call(base, { method: "PUT", json: { enabled: !repository.enabled } }) },
      ...(repository.kind === "git" ? [{ label: t("remove"), icon: "trash", destructive: true, testID: "repository-remove", run: async () => {
        if (await ask({ title: t("removeRepositoryTitle", { name: repository.name }), message: t("removeRepositoryBody"), confirm: t("remove"), destructive: true }) !== "confirm") return;
        await call(base, { method: "DELETE" });
      } }] : []),
    ])));
}

export function keepFocus(root: ParentNode) {
  const active = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
  const control = active?.dataset.testid;
  const scope = (["skill", "schedule", "connection-id", "machine", "provider"] as const).flatMap(key => {
    const value = active?.closest<HTMLElement>(`[data-${key}]`)?.getAttribute(`data-${key}`);
    return value == null ? [] : [`[data-${key}="${CSS.escape(value)}"] `];
  })[0] ?? "";
  return () => {
    if (!control) return;
    let replacement = root.querySelector<HTMLElement>(`${scope}[data-testid="${CSS.escape(control)}"]`);
    if (!replacement && scope && active?.closest("[data-machine], [data-provider]")) {
      replacement = root.querySelector<HTMLElement>(`${scope}button, ${scope}select`) ?? root.querySelector<HTMLElement>('[data-testid="machine-pair"]');
    }
    replacement?.focus({ preventScroll: true });
  };
}

export type SkillRow = { name: string; description: string; source: string; path: string; services: string[]; enabled: boolean; lastUsedAt: number | null; deletable: boolean; builtIn?: boolean;
  removalRevision?: string; useRevision?: string;
  learned?: { site: string; at: string } | { from: "chats"; at: string; uses: number; title?: string } };
/** How a learned skill came to be: reading a site, or (decision 0072) the person's requests, with how often it's been used. */
const learnedMeta = (learned: NonNullable<SkillRow["learned"]>) => "from" in learned
  ? t(learned.uses === 1 ? "skillUsedOneMeta" : learned.uses ? "skillUsedMeta" : "skillNotUsedMeta", { count: learned.uses, time: learnedWhen(learned.at) })
  : t("skillLearnedMeta", { site: learned.site, time: learnedWhen(learned.at) });

function newSkill(refresh: () => void, protectDraft = false) {
  return formDialog({ title: t("newSkill"), testID: "skill-dialog", confirm: t("save"), protectDraft, fields: [
    { name: "name", label: t("skillName"), placeholder: "trip-planner", testID: "skill-name" },
    { name: "description", label: t("skillWhen"), testID: "skill-description" },
    { name: "instructions", label: t("skillInstructions"), kind: "textarea", rows: 8, testID: "skill-instructions" }],
  submit: async values => {
    const skill = await api<SkillRow>("/api/skills", { method: "POST", json: values });
    toast(t("skillCreated", { name: skill.name }));
    refresh();
  } });
}

function skillRow(skill: SkillRow, refresh: () => void, protectDraft = false) {
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: skill.enabled, "aria-label": t("skillToggle", { name: skill.name }), "data-testid": "skill-toggle" });
  const row = h("div", { className: `row skill-row${skill.enabled ? "" : " off"}`, "data-testid": "skill-row", "data-skill": skill.name },
    h("button", { type: "button", className: "skill-open", "data-testid": "skill-open", onclick: () => openSkillDetails(skill.name, refresh, protectDraft) },
      h("span", { className: "row-icon" }, icon("book", 18)),
      h("div", { className: "row-text" }, h("div", { className: "row-name" }, skill.name), h("div", { className: "muted small clamp" }, skill.description),
        h("div", { className: "faint small", "data-testid": "skill-used" }, skill.lastUsedAt ? t("lastUsed", { time: relativeTime(skill.lastUsedAt) }) : t("notUsed")))),
    h("div", { className: "row-actions" }, protectDraft ? h("label", { className: "management-switch", "data-testid": "skill-toggle-target" }, toggle) : toggle,
      skill.deletable ? more(skill.name, "skill-menu", () => [deleteSkill(skill, refresh)]) : h("span", { className: "icon-spacer", "aria-hidden": "true" })));
  bindSkillToggle(toggle, row, skill);
  return row;
}

// "Just now" reads mid-sentence after "Learned", so lower-case it in languages with case.
const learnedWhen = (at: string) => { const value = relativeTime(Date.parse(at)); return value === t("justNow") ? value.toLocaleLowerCase(locale) : value; };

function bindSkillToggle(toggle: HTMLInputElement, row: HTMLElement, skill: SkillRow, checked?: { invalidate(): void; refresh(): void }) {
  let saving = false;
  toggle.addEventListener("change", async () => {
    if (saving) { toggle.checked = skill.enabled; return; }
    const enabled = toggle.checked;
    saving = true;
    checked?.invalidate();
    toggle.setAttribute("aria-busy", "true");
    try {
      const path = `/api/skills/${encodeURIComponent(skill.name)}`;
      if (checked) {
        if (!skill.useRevision) throw new Error(t("skillUnavailable"));
        const result = await api<{ name: string; enabled: boolean; useRevision: string }>(path + "/use",
          { method: "PUT", json: { enabled, expectedRevision: skill.useRevision } });
        if (result.name !== skill.name || result.enabled !== enabled || result.useRevision !== skill.useRevision) throw new Error(t("skillUseUnconfirmed"));
      } else await api(path + "/enabled", { method: "PUT", json: { enabled } });
      skill.enabled = toggle.checked = enabled;
      row.classList.toggle("off", !enabled);
    } catch (error) {
      toggle.checked = skill.enabled;
      failed(error);
      checked?.refresh();
    } finally {
      saving = false;
      toggle.removeAttribute("aria-busy");
    }
  });
}

const deleteSkill = (skill: SkillRow, refresh: () => void): MenuItem => ({ label: t("delete"), icon: "trash", destructive: true, testID: "skill-delete", run: async () => {
  if (await ask({ title: t("deleteSkillTitle", { name: skill.name }), message: t(skill.learned && "site" in skill.learned ? "deleteLearnedSkillBody" : "deleteSkillBody"), confirm: t("delete"), destructive: true }) !== "confirm") return;
  const path = `/api/skills/${encodeURIComponent(skill.name)}`;
  if (skill.removalRevision !== undefined) {
    await api(`${path}/personal`, { method: "DELETE", json: { expectedRevision: skill.removalRevision, confirm: true } }).then(refresh, failed);
  } else await api(path, { method: "DELETE" }).then(refresh, failed);
} });

function skillUpload(refresh: () => void, review = false) {
  const picker = h("input", { type: "file", accept: ".md,.skill,text/markdown", hidden: true, "data-testid": "skill-upload-input" });
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    if (review) {
      if (!/\.(md|skill)$/i.test(file.name) || !file.size || file.size > 1_048_576) { failed(new Error(t("skillFileLimit"))); return; }
      if (await ask({ title: t("skillImportTitle", { name: file.name }), message: t("skillImportBody"), confirm: t("uploadSkill") }) !== "confirm" ||
          !picker.isConnected) return;
    }
    try {
      const skill = await api<SkillRow>("/api/skills/import", { method: "POST", body: file });
      if (review && (!skill?.name || skill.source !== "profile" || !skill.deletable || !skill.useRevision)) {
        throw new Error(t("skillUseUnconfirmed"));
      }
      toast(t("skillAdded", { name: skill.name }));
      refresh();
    } catch (error) {
      failed(error, review ? t("skillUseUnconfirmed") : undefined);
      if (review) refresh();
    }
  });
  return picker;
}

/** Rich pages: Settings → Skills, every skill the agent can use in Muse-style sections, with learned skills first. */
/** Rich pages: the agent's skills in a sheet, opened from Identity → Skills (Muse has no Skills page in Settings). */
export function openSkillsSheet(onClose?: () => void) {
  const view = sheet({ testID: "skills-sheet", className: "skills-sheet", label: t("skills"), ...(onClose ? { onClose } : {}) });
  const body = h("div", { className: "sheet-body skills-sheet-body" });
  view.dialog.replaceChildren(
    h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("skills")),
      h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), onclick: () => view.close() }, icon("close", 20)))), body);
  let token = 0;
  const draw = async () => {
    const mine = ++token, live = () => mine === token && view.open() && view.dialog.isConnected;
    try {
      const page = await skillsSettings({ live, refresh: () => void draw(), invalidate: () => { token++; } });
      if (page && live()) {
        const restore = keepFocus(body);
        body.replaceChildren(page);
        restore();
      }
    }
    catch (error) { if (live()) failed(error); }
  };
  void draw();
  return view;
}

export async function skillsSettings(options: { live(): boolean; refresh(): void; invalidate(): void }) {
  const { skills, checkedUse } = await api<{ skills: SkillRow[]; checkedUse?: boolean }>("/api/skills");
  if (!options.live()) return null;
  const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map<string, SkillRow[]>();
  for (const skill of sorted) {
    const key = skill.learned ? "learned" : skill.source;
    groups.set(key, [...groups.get(key) ?? [], skill]);
  }
  const repositories = [...groups.keys()].filter(key => !["learned", "profile", "system"].includes(key)).sort();
  const title = (key: string) => key === "learned" ? t("learnedSkills") : key === "profile" ? t("yourSkills") : key === "system" ? t("builtInSkills") : key === "local" ? t("localRepository") : key;
  const fromChats = skills.some(skill => skill.learned && "from" in skill.learned);
  const note = (key: string) => key === "learned" ? t(fromChats ? "learnedSkillsChatsBody" : "learnedSkillsBody") : key === "system" ? t("builtInSkillsBody") : null;
  const row = (skill: SkillRow) => {
    const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: skill.enabled, "aria-label": t("skillToggle", { name: skill.name }), "data-testid": "skill-toggle" });
    const meta = skill.learned ? learnedMeta(skill.learned)
      : skill.lastUsedAt ? t("lastUsed", { time: relativeTime(skill.lastUsedAt) }) : t("notUsed");
    const element = h("div", { className: `permission-row skill-row${skill.enabled ? "" : " off"}`, "data-testid": "skill-row", "data-skill": skill.name },
      h("button", { type: "button", className: "skill-open permission-row-text", "data-testid": "skill-open", onclick: () => openSkillDetails(skill.name, options.refresh) },
        h("span", { className: "permission-row-title" }, skill.learned && "from" in skill.learned && skill.learned.title || skill.name),
        skill.description ? h("small", { className: "clamp" }, skill.description) : null,
        h("small", { className: "skill-meta", "data-testid": "skill-used" }, meta)),
      checkedUse ? h("label", { className: "management-switch", "data-testid": "skill-toggle-target" }, toggle) : toggle,
      skill.deletable && (!checkedUse || skill.source === "profile" && skill.removalRevision)
        ? more(skill.name, "skill-menu", () => [deleteSkill(skill, options.refresh)]) : h("span", { className: "icon-spacer", "aria-hidden": "true" }));
    bindSkillToggle(toggle, element, skill, checkedUse ? options : undefined);
    return element;
  };
  const section = (key: string, rows: Node[]) => h("section", { className: "permission-page permission-section skills-section", "data-testid": "skills-section", "data-section": key },
    h("h3", {}, title(key)), note(key) ? h("p", { className: "skills-note" }, note(key)) : null, h("div", { className: "permission-card" }, ...rows));
  const picker = skillUpload(options.refresh, checkedUse);
  return h("div", { className: `skills-settings${checkedUse ? " checked-skills" : ""}`, "data-testid": "skills-settings" },
    h("div", { className: "skills-head" }, h("p", { className: "settings-intro" }, t("skillsBody")),
      h("div", { className: "setting-actions" },
        h("button", { type: "button", className: "button secondary small", "data-testid": "skill-upload", onclick: () => picker.click() }, icon("upload", 16), h("span", {}, t("uploadSkill"))),
        h("button", { type: "button", className: "button primary small", "data-testid": "skill-new", onclick: () => void newSkill(options.refresh) }, icon("plus", 16), h("span", {}, t("newSkill"))), picker)),
    ...groups.has("learned") ? [section("learned", groups.get("learned")!.map(row))] : [],
    section("profile", groups.has("profile") ? groups.get("profile")!.map(row) : [h("div", { className: "permission-row" }, h("small", { "data-testid": "skills-empty" }, t("noSkills")))]),
    ...repositories.map(key => section(key, groups.get(key)!.map(row))),
    ...groups.has("system") ? [section("system", groups.get("system")!.map(row))] : []);
}

export async function skillsContent(options: { live(): boolean; refresh(): void; group(title: string, rows: Node[]): Node; protectDraft?: boolean }) {
  const skills = (await api<{ skills: SkillRow[] }>("/api/skills")).skills;
  if (!options.live()) return null;
  const groups = new Map<string, SkillRow[]>();
  for (const skill of [...skills].sort((a, b) => a.name.localeCompare(b.name))) groups.set(skill.source, [...groups.get(skill.source) ?? [], skill]);
  const order = ["profile", ...[...groups.keys()].filter(source => source !== "profile" && source !== "system").sort(), "system"];
  const title = (source: string) => source === "profile" ? t("yourSkills") : source === "system" ? t("systemSkills") : source === "local" ? t("localRepository") : source;
  const picker = skillUpload(options.refresh);
  const actions = h("div", { className: "setting-actions" },
    h("button", { type: "button", className: "button primary small", "data-testid": "skill-new", onclick: () => void newSkill(options.refresh, options.protectDraft) }, icon("plus", 16), h("span", {}, t("newSkill"))),
    h("button", { type: "button", className: "button secondary small", "data-testid": "skill-upload", onclick: () => picker.click() }, icon("upload", 16), h("span", {}, t("uploadSkill"))), picker);
  return [actions, ...(groups.has("profile") ? [] : [options.group(t("yourSkills"), [emptyRow(t("noSkills"), "skills-empty")])]),
    ...order.filter(source => groups.has(source)).map(source => options.group(title(source), groups.get(source)!.map(skill => skillRow(skill, options.refresh, options.protectDraft))))];
}

const weekdays = (values: unknown) => {
  const days = (Array.isArray(values) ? values : []).map(value => typeof value === "number" ? value : ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    .indexOf(String(value).toLowerCase())).filter(day => day >= 0 && day <= 7);
  const formatter = new Intl.DateTimeFormat(region(), { weekday: "short", timeZone: "UTC" });
  return days.map(day => formatter.format(new Date(Date.UTC(2023, 0, 1 + (day % 7))))).join(locale === "zh-Hans" ? "、" : ", ");
};
const clock = (recurrence: Recurrence) => {
  const hour = Number(recurrence.hour ?? String(recurrence.time ?? "").split(":")[0]), minute = Number(recurrence.minute ?? String(recurrence.time ?? "").split(":")[1] ?? 0);
  if (!Number.isFinite(hour)) return String(recurrence.time ?? "");
  const text = new Date(2023, 0, 1, hour, Number.isFinite(minute) ? minute : 0).toLocaleTimeString(region(), { hour: "numeric", minute: "2-digit" });
  const zone = typeof recurrence.timeZone === "string" ? recurrence.timeZone : "";
  return zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? `${text} (${zone})` : text;
};
export function recurrenceText(recurrence: Recurrence | string, summary?: string) {
  if (typeof recurrence === "string") return recurrence;
  const kind = String(recurrence.kind ?? recurrence.type ?? "");
  if (kind === "once") return t("once", { time: when((recurrence.at ?? recurrence.date ?? recurrence.fireAt) as number | string | null) });
  if (kind === "interval") {
    const seconds = Number(recurrence.seconds ?? recurrence.interval ?? 0);
    return seconds === 86_400 ? t("everyDay") : seconds % 86_400 === 0 ? t("everyDays", { count: seconds / 86_400 }) : seconds % 3_600 === 0 ? t("everyHours", { count: seconds / 3_600 })
      : seconds % 60 === 0 ? t("everyMinutes", { count: seconds / 60 }) : t("everySeconds", { count: seconds });
  }
  if (kind === "daily") return t("dailyAt", { time: clock(recurrence) });
  if (kind === "weekly") return t("weeklyAt", { days: weekdays(recurrence.weekdays ?? recurrence.days ?? [Number(recurrence.weekday) - 1]), time: clock(recurrence) });
  return summary ?? kind;
}
const outcomeOf = (value: ScheduleRow["lastOutcome"]) => typeof value === "string" ? value : value?.outcome ?? value?.kind ?? value?.status ?? null;
const labelKey = (prefix: "state" | "outcome", value: string) => `${prefix}${value.charAt(0).toUpperCase()}${value.slice(1)}` as StringKey;
const translated = (prefix: "state" | "outcome", value: string) => { try { return t(labelKey(prefix, value)); } catch { return value; } };

function listCache<T>(path: string, key: string) {
  let list: T[] | undefined;
  let request: Promise<T[]> | undefined;
  let followUp: Promise<T[]> | undefined;
  const watchers = new Set<(list: T[]) => void>();
  const load = (): Promise<T[]> => {
    if (request) {
      followUp ??= request.catch(() => []).then(() => { followUp = undefined; return load(); });
      return followUp;
    }
    const current = api<Record<string, T[]>>(path).then(body => {
      const loaded = body[key] ?? [];
      list = loaded;
      for (const watcher of [...watchers]) watcher(loaded);
      return loaded;
    }).finally(() => { request = undefined; });
    request = current;
    return current;
  };
  return { cached: () => list, load, watch: (watcher: (list: T[]) => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; } };
}
const scheduleCache = listCache<ScheduleRow>("/api/schedules", "schedules");
const skillCache = listCache<SkillRow>("/api/skills", "skills");
export const cachedSchedules = scheduleCache.cached, loadSchedules = scheduleCache.load;
export const cachedSkills = skillCache.cached, loadSkills = skillCache.load;
const watchSchedules = scheduleCache.watch;
const scheduleOn = (schedule: ScheduleRow) => schedule.state === "active" || schedule.state === "running";
export const dateTime = (value: number | string | null | undefined, zone?: unknown) => {
  const milliseconds = time(value);
  if (milliseconds === null) return "";
  const other = typeof zone === "string" && zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? zone : null;
  const text = new Date(milliseconds).toLocaleString(region(), { dateStyle: "medium", timeStyle: "short", ...(other ? { timeZone: other } : {}) });
  return other ? `${text} (${other})` : text;
};

/** Decision 0295: the lists show what is live; a paused or ended task is history. A copy saved by an earlier Host has only the state to go by. */
export const taskPhase = (schedule: ScheduleRow) => schedule.phase
  ?? (scheduleOn(schedule) ? "live" : schedule.state === "paused" && !schedule.authorization?.revokedAt ? "paused" : "ended");
const oneTime = (schedule: ScheduleRow) => typeof schedule.recurrence === "object" && String(schedule.recurrence.type ?? schedule.recurrence.kind ?? "") === "once";
/** How often a task runs and when it ends: what the chat says once it is set up. */
export function taskLife(schedule: ScheduleRow, every = recurrenceText(schedule.recurrence, schedule.summary)) {
  if (oneTime(schedule)) return every;
  const time = when(schedule.deadline);
  return time ? t(schedule.followThrough ? "taskLifeWait" : "taskLifeUntil", { every, time }) : t("taskLifeOpen", { every });
}
/** One word or two for where a task stands. */
export function taskStanding(schedule: ScheduleRow) {
  const phase = taskPhase(schedule), outcome = outcomeOf(schedule.lastOutcome);
  if (phase === "live") return t(schedule.waitsForComputer ? "taskWaitsForComputer" : schedule.state === "running" ? "taskRunning" : "taskScheduled");
  if (phase === "paused") return t(outcome === "failed" ? "taskPausedFailed" : "taskPaused");
  return t(schedule.authorization?.revokedAt || schedule.state === "completed" && outcome === "cancelled" ? "taskEndStopped"
    : schedule.state === "completed" ? outcome === "failed" ? "taskEndFailed" : "taskEndDone"
    : oneTime(schedule) && !schedule.lastRunAt ? "taskEndMissed" : "taskEndLate");
}
export const taskPastText = (schedule: ScheduleRow) => [taskStanding(schedule), taskPhase(schedule) === "paused" ? recurrenceText(schedule.recurrence, schedule.summary) : when(schedule.endedAt)].filter(Boolean).join(" · ");
/** The closed History below a list: what can go on first, then the latest to end. `state` outlives a redraw of the page around it. */
export function taskHistory(schedules: ScheduleRow[], state: { open: boolean; shown: number }, testID: string, row: (schedule: ScheduleRow) => Node, record: Node | null = null) {
  const rank = (schedule: ScheduleRow) => taskPhase(schedule) === "paused" ? Infinity : schedule.endedAt ?? 0;
  const past = schedules.filter(schedule => taskPhase(schedule) !== "live").sort((a, b) => rank(a) === rank(b) ? a.name.localeCompare(b.name) : rank(b) - rank(a));
  if (!past.length && !record) return null;
  const list = h("div", { id: `${testID}-list`, className: "task-past-list", "data-testid": `${testID}-list`, hidden: !state.open });
  const draw = () => list.replaceChildren(...past.slice(0, state.shown).map(row), ...past.length > state.shown
    ? [h("button", { type: "button", className: "muse-tasks-all", "data-testid": `${testID}-more`, onclick: () => { state.shown += 10; draw(); } }, t("taskSeeMore"))] : [], ...record ? [record] : []);
  const toggle = h("button", { type: "button", className: "task-past-toggle", "aria-expanded": String(state.open), "aria-controls": list.id, "data-testid": testID, onclick: () => {
    state.open = !state.open; list.hidden = !state.open; toggle.setAttribute("aria-expanded", String(state.open));
  } }, h("span", {}, t("taskPast")), icon("chevron", 12));
  draw();
  return h("section", { className: "task-past" }, toggle, list);
}

const followCard = { locked: "followCardLocked", bridge: "followCardBridge", screen: "followCardScreen", accessibility: "followCardAccessibility", off: "followCardOff" } as const;
const desktopChecks = { missed: "desktopMissed", uncertain: "desktopUncertain", decision: "desktopDecision",
  observed: "desktopObserved", ready: "desktopReady" } as const;
const keySymbols: Record<string, string> = { ControlOrMeta: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧" };
/** A key as the Mac's keyboard names it: ⌘ and the like for modifiers, Return for Enter. */
const keyLabel = (key: string) => key.split("+").map(part => keySymbols[part] ?? (part === "Enter" ? t("followKeyReturn") : part === "Escape" ? "Esc"
  : part.length === 1 ? part.toUpperCase() : part)).join("");
/** Decision 0073: the step a follow-through will do without asking, while it's still waiting. */
const askedLine = (schedule: ScheduleRow | null | undefined) => {
  const asked = schedule?.followThrough?.asked;
  return asked && scheduleOn(schedule!) ? t("followCardAsked", { app: asked.app, key: keyLabel(asked.key) }) : "";
};
export function scheduleSummary(schedule: ScheduleRow | null | undefined) {
  if (schedule === undefined) return "";
  if (schedule === null) return t("scheduleUnavailable");
  // Decision 0057: a follow-through says what's in its way, or how it ended. Decision 0300: also when nobody can see what it waits for.
  const follow = schedule.followThrough, live = taskPhase(schedule) === "live";
  if (follow?.blocked && live) return t(followCard[follow.blocked as keyof typeof followCard] ?? "followCardLocked");
  if (follow?.unseen && live) return t(followCard[follow.unseen.why as keyof typeof followCard] ?? "followCardUnseen");
  if (follow && schedule.state === "expired") return t("followCardExpired");
  return live ? taskLife(schedule) : taskPastText(schedule);
}

export function scheduleCard(created: { id: string; name?: string }, schedule: ScheduleRow | null | undefined, element?: HTMLButtonElement) {
  const name = schedule?.name || created.name || t("schedule");
  const card = element ?? h("button", { type: "button", className: "page-card schedule-card", "data-testid": "schedule-card", "data-schedule": created.id },
    h("span", { className: "page-icon" }, icon("clock", 18)),
    h("span", { className: "page-text" }, h("span", { className: "page-title" }), h("span", { className: "page-host", "data-testid": "schedule-card-summary" }),
      h("span", { className: "page-host schedule-asked", "data-testid": "schedule-card-asked" }),
      h("span", { className: "page-host schedule-runs-on", "data-testid": "schedule-card-runs-on" })),
    icon("chevron", 14));
  card.classList.toggle("closed", schedule === null);
  card.querySelector(".page-title")!.textContent = name;
  card.querySelector("[data-testid=schedule-card-summary]")!.textContent = scheduleSummary(schedule);
  const asked = card.querySelector<HTMLElement>("[data-testid=schedule-card-asked]")!;
  asked.textContent = askedLine(schedule);
  asked.hidden = !asked.textContent;
  // Decision 0080: where it runs, and whether it pauses while the computer sleeps.
  const where = card.querySelector<HTMLElement>("[data-testid=schedule-card-runs-on]");
  if (where) { where.textContent = schedule ? runsOn()?.text ?? "" : ""; where.hidden = !where.textContent; }
  card.onclick = () => openScheduleDetails(created.id, name);
  return card;
}

const sheetGroup = (title: string | null, ...rows: (Node | null)[]) => h("section", { className: "settings-group" },
  title ? h("h3", { className: "settings-group-title" }, title) : null, h("div", { className: "settings-card" }, ...rows));
const sheetRow = (title: string, options: { value?: string; description?: string; testID: string; muted?: boolean }) =>
  h("div", { className: "setting-row", "data-testid": options.testID },
    h("div", { className: "setting-text" }, h("div", { className: `setting-title${options.muted ? " muted" : ""}` }, title),
      options.description ? h("div", { className: "setting-description" }, options.description) : null),
    options.value ? h("span", { className: "setting-value" }, options.value) : null);

const scopeRows: Record<string, StringKey> = { "Each new match:": "taskScopeWhen", "Ends (UTC):": "taskScopeUntil", "Access ends (UTC):": "taskScopeUntil", "App and window:": "taskScopeWindow",
  "Run the selected model and save results in this task:": "taskScopeModel" };
const scopeNotes = new Set(["It can only do what is listed. You can pause or delete it at any time.",
  "Other actions are skipped and recorded. No passwords, payments, sending or deletion."]);
/** What a recurring task does, a labelled row each, with times on this device's clock; then what it may do. A line it doesn't know is shown as it came. */
export function taskScope(description: string, saved?: ScheduleRow) {
  const lines = description.split("\n"), rows: [string, string][] = [], can: string[] = [], notes: string[] = [];
  const plain = (line = "") => { try { return String(JSON.parse(line)); } catch { return line; } };
  let once = false;
  for (let index = 2; index < lines.length; index++) {
    const line = lines[index]!, key = scopeRows[line], seconds = /^every (\d+) seconds$/.exec(line)?.[1];
    if (key) {
      // The app's own identifier is for the Host.
      const said = plain(lines[++index]), value = key === "taskScopeWindow" ? said.replace(/ \([\w-]+(?:\.[\w-]+)+\)(?= · )/, "") : said;
      rows.push([t(key), key === "taskScopeUntil" ? dateTime(value) || `${value} (UTC)` : key === "taskScopeModel" ? t("taskScopeSaves", { model: value }) : value]);
    } else if (seconds) rows.push([t(once ? "taskScopeRuns" : "taskScopeChecks"), recurrenceText({ type: "interval", seconds: Number(seconds) })]);
    else if (/^(daily|weekly) /.test(line)) rows.push([t(once ? "taskScopeRuns" : "taskScopeChecks"), saved ? recurrenceText(saved.recurrence, saved.summary) : hostText(line)]);
    else if (line === "Until you stop it.") rows.push([t("taskScopeUntil"), t("taskScopeUntilStopped")]);
    else if (line === "No app or window access.") rows.push([t("taskScopeWindow"), t("taskScopeNoWindow")]);
    else if (line === "At every scheduled run:") once = true;
    else (scopeNotes.has(line) ? notes : can).push(hostText(line));
  }
  return h("div", { className: "task-scope", "data-testid": "task-scope" },
    h("div", {}, saved ? null : h("strong", {}, plain(lines[0])), h("p", {}, plain(lines[1]))),
    h("dl", {}, ...rows.flatMap(([label, value]) => [h("dt", {}, label), h("dd", { dir: "auto" }, value)])),
    can.length ? h("div", {}, h("div", { className: "task-scope-label" }, t("taskScopeCan")), h("ul", {}, ...can.map(line => h("li", {}, icon("check", 14), h("span", {}, line))))) : null,
    h("p", { className: "task-scope-note" }, notes.join(locale === "zh-Hans" ? "" : " ")));
}
/** Under its name, what a recurring task does and may do. It stops with Pause or Delete. */
export const taskAuthorization = (schedule: ScheduleRow) => schedule.authorization ? h("section", { className: "task-authorization", "data-testid": "task-authorization" },
  h("h3", {}, t("taskGrantTitle")), taskScope(schedule.authorization.description, schedule)) : null;

export function openScheduleDetails(id: string, fallback: string, onClose?: () => void, protectDraft = false) {
  let stop = () => {};
  const view = sheet({ testID: "schedule-details", className: `schedule-sheet${protectDraft ? " personal-management-sheet" : ""}`, label: fallback, onClose: () => { stop(); onClose?.(); } });
  const path = `/api/schedules/${encodeURIComponent(id)}`;
  const refresh = () => loadSchedules().catch(failed);
  const render = (list: ScheduleRow[] | undefined) => {
    if (!view.open()) return;
    const schedule = list === undefined ? undefined : list.find(row => row.id === id) ?? null;
    const restore = keepFocus(view.dialog);
    const scroll = view.dialog.querySelector(".sheet-body")?.scrollTop ?? 0;
    const tool = (name: IconName, label: string, testID: string, run: () => void, disabled = false) =>
      h("button", { type: "button", className: "icon-button", "aria-label": label, title: label, "data-testid": testID, disabled, onclick: run }, icon(name, 20));
    const phase = schedule ? taskPhase(schedule) : null, on = phase === "live";
    const outcome = schedule ? outcomeOf(schedule.lastOutcome) : null;
    const check = schedule?.followThrough?.desktopCheck;
    const failure = schedule && outcome === "failed" && !(check?.status === "missed" && on) ? schedule.lastError : null;
    const report = schedule?.state !== "running" && outcome === "succeeded" ? schedule?.lastReport : null;
    const body = schedule === undefined ? h("div", { className: "page-loading" }, h("span", { className: "spinner", "aria-hidden": "true" }))
      : schedule === null ? sheetGroup(null, sheetRow(t("scheduleUnavailable"), { testID: "schedule-unavailable", muted: true }))
      : h("div", {},
        on ? null : sheetGroup(null, sheetRow(taskPastText(schedule), { testID: "schedule-standing" })),
        taskAuthorization(schedule),
        schedule.goal ? sheetGroup(t("pfGoalFollowing"),
          sheetRow(t("pfGoalModel"), { value: `${schedule.goal.model.provider}/${schedule.goal.model.modelId}`, testID: "schedule-model" }),
          sheetRow(t("pfClockZone", { zone: schedule.goal.timeZone }), { testID: "schedule-goal-zone" }),
          sheetRow(t("pfGoalScope"), { testID: "schedule-goal-scope",
            ...(schedule.limits ? { description: t("pfGoalBudget", { requests: schedule.limits.requests, seconds: schedule.limits.milliseconds / 1000 }) } : {}) }),
          sheetRow(schedule.state === "running" ? t("stateRunning") : outcome && outcome !== "succeeded" ? translated("outcome", outcome)
            : t(report?.outcome === "updated" ? "pfGoalUpdated" : report?.outcome === "no_change" ? "pfGoalLastNoChange" : "pfGoalNeverChecked"),
          { ...(report ? { value: dateTime(report.at, schedule.goal.timeZone) } : {}), testID: "schedule-last-check" }),
          schedule.modelAvailable === false ? sheetRow(t("pfGoalModelUnavailable"), { testID: "schedule-model-unavailable", muted: true }) : null,
          schedule.conversationId !== null && schedule.conversationId !== undefined ? h("a", { className: "setting-row link-row",
            href: `#/c/${schedule.conversationId}`, "data-testid": "schedule-goal-history", onclick: () => view.close() },
          h("span", { className: "setting-title" }, t("openLastRun")), icon("chevron", 16)) : null,
          h("a", { className: "setting-row link-row", href: `#/goals/${schedule.goal.id}`, "data-testid": "schedule-goal-open",
            onclick: () => view.close() }, h("span", { className: "setting-title" }, t("museGoals")), icon("chevron", 16))) : null,
        schedule.prompt && !schedule.authorization ? sheetGroup(t("schedulePrompt"), h("div", { className: "setting-row" }, h("div", { className: "setting-text" },
          h("div", { className: "setting-title schedule-prompt", "data-testid": "schedule-prompt" }, schedule.prompt)))) : null,
        sheetGroup(null,
          check ? sheetRow(t("desktopCheckAt", { time: dateTime(check.at) }), { testID: "schedule-desktop-check",
            description: [t(desktopChecks[check.status]), check.unlockedByHost ? t("desktopUnlocked") : ""].filter(Boolean).join(" ") }) : null,
          schedule.condition && !schedule.authorization ? sheetRow(t("stopWhen"), { description: schedule.condition, testID: "schedule-condition-row" }) : null,
          schedule.followThrough?.asked ? sheetRow(t("followAskedTitle"), { description: t("followAskedDetail", { app: schedule.followThrough.asked.app,
            key: keyLabel(schedule.followThrough.asked.key) }), testID: "schedule-asked-row" }) : null,
          schedule.deadline !== null && schedule.deadline !== undefined ? sheetRow(t("deadline"), { value: dateTime(schedule.deadline), testID: "schedule-deadline-row" }) : null,
          sheetRow(t("repeat"), { value: recurrenceText(schedule.recurrence, schedule.summary), testID: "schedule-repeat-row" }),
          on && schedule.nextFireAt !== null ? sheetRow(t("nextRunLabel"), { value: dateTime(schedule.nextFireAt, typeof schedule.recurrence === "object" ? schedule.recurrence.timeZone : null),
            testID: "schedule-next-row" }) : null,
          failure ? sheetRow(document.documentElement.hasAttribute("data-muse") ? hostText(failure) : failure, { testID: "schedule-failure", muted: true }) : null),
        schedule.authorization && schedule.runs?.length ? sheetGroup(t("taskRunHistory"), ...schedule.runs.map(run =>
          sheetRow(dateTime(run.at), { description: run.note ? hostText(run.note) : translated("outcome", run.result ?? run.outcome), testID: "task-run-note" }))) : null,
        sheetGroup(null, h("button", { type: "button", className: "setting-row link-row destructive", "data-testid": "schedule-details-delete", onclick: async () => {
          if (await ask({ title: t("deleteScheduleQuestion"), message: t("deleteScheduleNote"), confirm: t("deleteSchedule"), destructive: true }) !== "confirm") return;
          await api(path, { method: "DELETE" }).then(() => { view.close(); void refresh(); }, failed);
        } }, h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, t("deleteSchedule"))))));
    view.dialog.replaceChildren(
      h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title", "data-testid": "schedule-title" }, schedule?.name ?? fallback),
        h("div", { className: "sheet-tools" },
          schedule && phase !== "ended" ? tool("pencil", t("edit"), "schedule-edit", () => void editSchedule(schedule, protectDraft), schedule.state === "running") : null,
          schedule && (schedule.nextFireAt !== null || check) && phase !== "ended" ? tool(on ? "pause" : "play", on ? t("pause") : t("resume"), "schedule-pause",
            () => void api(path, { method: "PUT", json: { enabled: !on } }).then(refresh, failed)) : null,
          tool("close", t("close"), "schedule-close", () => view.close()))),
      h("div", { className: "sheet-body" }, body));
    const scroller = view.dialog.querySelector(".sheet-body");
    if (scroller) scroller.scrollTop = scroll;
    restore();
  };
  stop = watchSchedules(render);
  render(cachedSchedules());
  void refresh();
}

export function skillCard(name: string, skill: SkillRow | null | undefined, element?: HTMLButtonElement) {
  const card = element ?? h("button", { type: "button", className: "page-card skill-card", "data-testid": "skill-card", "data-skill": name },
    h("span", { className: "page-icon" }, icon("file", 18)),
    h("span", { className: "page-text" }, h("span", { className: "page-title" }), h("span", { className: "page-host", "data-testid": "skill-card-description" })),
    icon("chevron", 14));
  card.hidden = skill === undefined || !!skill?.builtIn;
  card.classList.toggle("closed", skill === null);
  card.querySelector(".page-title")!.textContent = `/${name}`;
  card.querySelector("[data-testid=skill-card-description]")!.textContent = skill === null ? t("skillUnavailable") : skill?.description ?? "";
  card.onclick = () => openSkillDetails(name);
  return card;
}

type SkillDetail = SkillRow & { instructions: string; editable: boolean; revision: string };

export function openSkillDetails(name: string, onClose?: () => void, protectDraft = false) {
  let stop = () => {};
  let token = 0;
  let shown: string | undefined;
  const view = sheet({ testID: "skill-details", className: `skill-sheet${protectDraft ? " personal-management-sheet" : ""}`, label: `/${name}`, onClose: () => { stop(); onClose?.(); } });
  const path = `/api/skills/${encodeURIComponent(name)}`;
  const render = (detail: SkillDetail | null | undefined) => {
    const signature = JSON.stringify(detail === undefined ? "loading" : detail && [detail.description, detail.instructions, detail.editable, detail.revision, detail.learned?.at]);
    if (!view.open() || signature === shown) return;
    shown = signature;
    const restore = keepFocus(view.dialog);
    const scroll = view.dialog.querySelector(".sheet-body")?.scrollTop ?? 0;
    const tool = (iconName: IconName, label: string, testID: string, run: () => void) =>
      h("button", { type: "button", className: "icon-button", "aria-label": label, title: label, "data-testid": testID, onclick: run }, icon(iconName, 20));
    const body = detail === undefined ? h("div", { className: "page-loading" }, h("span", { className: "spinner", "aria-hidden": "true" }))
      : detail === null ? sheetGroup(null, sheetRow(t("skillUnavailable"), { testID: "skill-unavailable", muted: true }))
      : h("div", { className: "skill-detail" },
        detail.description ? h("p", { className: "skill-description", "data-testid": "skill-description" }, detail.description) : null,
        detail.learned ? h("p", { className: "skill-learned", "data-testid": "skill-learned" }, "from" in detail.learned
          ? t("skillLearnedFromChats", { time: learnedWhen(detail.learned.at) }) : t("skillLearnedFrom", { site: detail.learned.site, time: learnedWhen(detail.learned.at) })) : null,
        h("div", { className: "markdown", "data-testid": "skill-instructions" }, markdown(detail.instructions, () => undefined, t("copyReply"))));
    view.dialog.replaceChildren(
      h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title", "data-testid": "skill-title" }, `/${name}`),
        h("div", { className: "sheet-tools" },
          detail?.editable ? tool("pencil", t("edit"), "skill-edit", () => void editSkill(detail, protectDraft).then(saved => { if (saved) void load(); })) : null,
          tool("close", t("close"), "skill-close", () => view.close()))),
      h("div", { className: "sheet-body" }, body));
    const scroller = view.dialog.querySelector(".sheet-body");
    if (scroller) scroller.scrollTop = scroll;
    restore();
  };
  const load = async () => {
    const current = ++token;
    const detail = await api<SkillDetail>(path).catch(error => {
      if (!(error instanceof Error && /not found/i.test(error.message))) failed(error);
      return null;
    });
    if (current === token) render(detail);
  };
  stop = skillCache.watch(() => void load());
  render(undefined);
  void load();
}

function editSkill(detail: SkillDetail, protectDraft = false) {
  return formDialog({ title: t("editSkill"), testID: "skill-editor", confirm: t("save"), protectDraft, fields: [
    { name: "description", label: t("skillWhen"), value: detail.description, testID: "skill-description-field" },
    { name: "instructions", label: t("skillInstructions"), kind: "textarea", rows: 10, value: detail.instructions, testID: "skill-instructions-field" }],
  submit: async values => {
    await api(`/api/skills/${encodeURIComponent(detail.name)}`, { method: "PUT", json: { description: values.description, instructions: values.instructions, revision: detail.revision } });
    toast(t("saved"));
  } });
}

const localInput = (milliseconds: number) => {
  const date = new Date(milliseconds), pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export async function editSchedule(schedule?: ScheduleRow, protectDraft = false, space?: { id: string; slot: string; expectedRevision: number; entrySha256: string }) {
  const guarded = protectDraft || schedule === undefined, key = crypto.randomUUID();
  const recurrence = typeof schedule?.recurrence === "object" ? schedule.recurrence : {};
  const kind = ["once", "interval", "daily", "weekly"].includes(String(recurrence.type)) ? String(recurrence.type) : "interval";
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = (kind === "daily" || kind === "weekly") && typeof recurrence.timeZone === "string" ? recurrence.timeZone : browserZone;
  const soon = Math.ceil((Date.now() + 3_600_000) / 60_000) * 60_000;
  const stored = time(recurrence.fireAt as number | undefined);
  const deadline = time(schedule?.deadline);
  const pad = (value: number) => String(value).padStart(2, "0");
  const field = (label: string, control: HTMLElement, testID: string) => {
    control.dataset.testid = testID;
    control.setAttribute("aria-label", label);
    return h("label", { className: "stack" }, h("span", { className: "label" }, label), control);
  };
  const name = h("input", { className: "field", value: schedule?.name ?? "", autocomplete: "off" });
  const prompt = h("textarea", { className: "field", rows: 4 });
  prompt.value = schedule?.prompt ?? "";
  const repeat = h("select", { className: "field" }, ...([["once", t("repeatOnce")], ["interval", t("repeatInterval")], ["daily", t("repeatDaily")], ["weekly", t("repeatWeekly")]] as const)
    .map(([value, label]) => h("option", { value }, label)));
  repeat.value = kind;
  const seconds = h("input", { className: "field", type: "number", min: 30, step: 1, inputmode: "numeric", value: String(schedule && kind === "interval" ? Number(recurrence.seconds) : 3_600) });
  const runAt = h("input", { className: "field", type: "datetime-local", min: localInput(Date.now()), value: localInput(kind === "once" && stored !== null && stored > Date.now() ? stored : soon) });
  const clockTime = h("input", { className: "field", type: "time",
    value: kind === "daily" || kind === "weekly" ? `${pad(Number(recurrence.hour))}:${pad(Number(recurrence.minute))}` : "09:00" });
  const dayNames = new Intl.DateTimeFormat(region(), { weekday: "long", timeZone: "UTC" });
  const day = h("select", { className: "field" }, ...[1, 2, 3, 4, 5, 6, 7].map(index => h("option", { value: String(index) }, dayNames.format(new Date(Date.UTC(2023, 0, index))))));
  day.value = String(kind === "weekly" ? Number(recurrence.weekday) : new Date().getDay() + 1);
  const condition = h("textarea", { className: "field", rows: 2 });
  condition.value = schedule?.condition ?? "";
  const conditionNote = h("p", { className: "muted small", "data-testid": "schedule-condition-note" }, t("conditionNote"));
  const hasDeadline = h("input", { type: "checkbox", className: "switch", role: "switch", checked: deadline !== null, "aria-label": t("deadline"), "data-testid": "schedule-has-deadline" });
  const stopAfter = h("input", { className: "field", type: "datetime-local", min: localInput(Date.now()), value: localInput(deadline ?? Date.now() + 86_400_000) });
  const enabled = h("input", { type: "checkbox", className: "switch", role: "switch", checked: false, "data-testid": "schedule-enabled", "aria-label": t("automationEnableSchedule") });
  const grants = !schedule && !space && document.documentElement.hasAttribute("data-task-grants"), repeats = !!schedule?.authorization;
  // A task that repeats stays one: what it may do was settled for that.
  if (repeats) repeat.querySelector("option[value=once]")?.remove();
  const reviewTask = () => grants && repeat.value !== "once";
  const save = () => t(reviewTask() ? "taskGrantSave" : "save");
  const choices = ([["notify", "taskGrantNotify"], ["readWeb", "taskGrantReadWeb"], ["readTodos", "taskGrantReadTodos"], ["readGoals", "taskGrantReadGoals"],
    ["createTodo", "taskGrantCreateTodo"]] as const).map(([operation, key]) => {
    const label = t(key);
    const control = h("input", { type: "checkbox", className: "switch", role: "switch", checked: operation === "notify",
      "aria-label": label, "data-testid": `task-operation-${operation}` });
    return { operation, control, row: h("label", { className: "switch-row" }, h("span", {}, label), control) };
  });
  const consent = h("section", { className: "editor-section", "data-testid": "task-grant-review" },
    h("strong", {}, t("taskGrantTitle")), h("p", { className: "muted small" }, t("taskGrantReview")), ...choices.map(item => item.row));
  const trigger = field(t("stopWhenOptional"), condition, "schedule-condition");
  let choseActivation = false;
  enabled.addEventListener("change", () => { choseActivation = true; });
  const rows = {
    seconds: field(t("everySecondsField"), seconds, "schedule-seconds"),
    runAt: field(t("runAt"), runAt, "schedule-run-at"),
    day: field(t("scheduleDay"), day, "schedule-day"),
    time: field(t("runAt"), clockTime, "schedule-time"),
    zone: zone === browserZone ? null : h("p", { className: "muted small", "data-testid": "schedule-zone" }, t("scheduleZone", { zone })),
    stopAfter: field(t("stopAfter"), stopAfter, "schedule-stop-after"),
  };
  const sync = () => {
    const value = repeat.value;
    rows.seconds.hidden = seconds.disabled = value !== "interval";
    rows.runAt.hidden = runAt.disabled = value !== "once";
    rows.day.hidden = day.disabled = value !== "weekly";
    rows.time.hidden = clockTime.disabled = value !== "daily" && value !== "weekly";
    if (rows.zone) rows.zone.hidden = rows.time.hidden;
    rows.stopAfter.hidden = stopAfter.disabled = !hasDeadline.checked;
    consent.hidden = !reviewTask();
    if (grants && !choseActivation) enabled.checked = reviewTask();
    const confirm = repeat.closest("form")?.querySelector<HTMLButtonElement>("[data-testid=dialog-confirm]");
    if (confirm) confirm.textContent = save();
    const label = t(reviewTask() || repeats ? "taskGrantWhen" : "stopWhenOptional");
    trigger.firstElementChild!.textContent = label;
    condition.setAttribute("aria-label", label);
    conditionNote.textContent = t(reviewTask() || repeats ? "taskGrantNote" : "conditionNote");
    conditionNote.hidden = !condition.value.trim();
  };
  for (const control of [repeat, hasDeadline]) control.addEventListener("change", sync);
  condition.addEventListener("input", sync);
  sync();
  const instant = (input: HTMLInputElement) => {
    const value = new Date(input.value).getTime();
    if (!input.value || !Number.isFinite(value) || guarded && localInput(value) !== input.value) throw new Error(t("automationInvalidTime"));
    return value;
  };
  return formDialog({ title: t(schedule ? "editSchedule" : "automationNewSchedule"), testID: "schedule-editor", confirm: save, protectDraft: guarded,
    message: guarded && !grants ? t("automationScheduleConsent") : undefined,
    content: h("div", { className: "schedule-editor" },
      h("div", { className: "editor-section" }, field(t("scheduleNameField"), name, "schedule-name"), field(t("schedulePrompt"), prompt, "schedule-prompt-field")),
      h("div", { className: "editor-section" }, field(t("repeat"), repeat, "schedule-repeat"), rows.seconds, rows.runAt, rows.day, rows.time, rows.zone),
      h("div", { className: "editor-section" }, trigger, conditionNote,
        h("label", { className: "switch-row" }, h("span", {}, t("deadline")), hasDeadline), rows.stopAfter),
      consent,
      schedule ? null : h("div", { className: "editor-section" }, h("label", { className: "switch-row" }, h("span", {}, t("automationEnableSchedule")), enabled))),
    submit: async () => {
      const [hour, minute] = clockTime.value.split(":").map(Number) as [number, number];
      const value = repeat.value;
      const next = value === "interval" ? { type: "interval", seconds: Number(seconds.value) }
        : value === "once" ? { type: "once", fireAt: instant(runAt) }
        : value === "daily" ? { type: "daily", hour, minute, timeZone: zone }
        : { type: "weekly", weekday: Number(day.value), hour, minute, timeZone: zone };
      try {
        await api(schedule ? `/api/schedules/${encodeURIComponent(schedule.id)}` : "/api/schedules", { method: schedule ? "PATCH" : "POST",
          headers: schedule ? {} : { "idempotency-key": key }, json: { name: name.value, prompt: prompt.value,
            condition: condition.value.trim() || null, deadline: hasDeadline.checked ? instant(stopAfter) : null, recurrence: next,
            ...reviewTask() ? { operations: choices.filter(choice => choice.control.checked).map(choice => choice.operation) } : {},
            ...(schedule ? {} : { enabled: enabled.checked, ...(space ? { space } : {}) }) } });
      } catch (error) {
        if (guarded && error instanceof TypeError) throw new Error(t(schedule ? "automationEditUnknown" : "automationSaveUnknown"));
        throw error;
      }
      if (guarded) toast(t("saved"));
      await loadSchedules().catch(guarded ? failed : () => {});
    } });
}

export function scheduleListRow(schedule: ScheduleRow, refresh: () => void, options: { triggerLabel?: string; protectDraft?: boolean } = {}) {
  const action = (label: string, iconName: IconName, run: () => Promise<unknown>, testID: string): MenuItem => ({ label, icon: iconName, testID, run: () => void run().then(refresh, failed) });
  const outcome = outcomeOf(schedule.lastOutcome), phase = taskPhase(schedule), paused = phase === "paused", finished = phase === "ended";
  const failure = outcome === "failed" && schedule.lastError ? document.documentElement.hasAttribute("data-muse") ? hostText(schedule.lastError) : schedule.lastError : null;
  const base = `/api/schedules/${encodeURIComponent(schedule.id)}`;
  return h("div", { className: "row schedule-row", "data-testid": "schedule-row", "data-schedule": schedule.id, "data-automation-type": "schedule" },
    h("button", { type: "button", className: "schedule-open", "data-testid": "schedule-row-open", onclick: () => openScheduleDetails(schedule.id, schedule.name, refresh, options.protectDraft) },
      h("span", { className: "row-icon" }, icon("clock", 18)),
      h("div", { className: "row-text" },
        h("div", { className: "row-heading" }, h("span", { className: "row-name" }, schedule.name),
          options.triggerLabel ? h("span", { className: "tag subtle automation-kind" }, options.triggerLabel) : null,
          h("span", { className: `tag${paused || finished ? " muted-tag" : ""}` }, phase === "live" ? translated("state", schedule.state) : taskStanding(schedule))),
        h("div", { className: "muted small" }, [phase === "live" ? taskLife(schedule) : recurrenceText(schedule.recurrence, schedule.summary), !finished && !paused && schedule.nextFireAt ? t("nextRun", { time: when(schedule.nextFireAt, typeof schedule.recurrence === "object" ? schedule.recurrence.timeZone : undefined) }) : null].filter(Boolean).join(" · ")),
        schedule.lastRunAt ? h("div", { className: `small ${outcome === "failed" ? "error-text" : "muted"}` },
          [t("lastRun", { time: when(schedule.lastRunAt) }), outcome ? translated("outcome", outcome) : null, failure].filter(Boolean).join(" · ")) : null)),
    h("div", { className: "row-actions" }, more(schedule.name, "schedule-menu", () => [
      ...(schedule.state === "running" || finished ? [] : [{ label: t("edit"), icon: "pencil" as const, testID: "schedule-menu-edit", run: () => void editSchedule(schedule, options.protectDraft).then(saved => { if (saved) refresh(); }) }]),
      ...(finished ? [] : [action(t("runNow"), "play", () => api(`${base}/run`, { method: "POST" }).then(() => toast(t("scheduleStarted"))), "schedule-run"),
        action(paused ? t("resume") : t("pause"), paused ? "play" : "pause", () => api(base, { method: "PUT", json: { enabled: paused } }), "schedule-toggle")]),
      ...(schedule.conversationId !== null && schedule.conversationId !== undefined ? [{ label: t("openLastRun"), icon: "forward" as const, testID: "schedule-open", run: () => { location.hash = `#/c/${schedule.conversationId}`; } }] : []),
      { label: t("delete"), icon: "trash", destructive: true, testID: "schedule-delete", run: async () => {
        if (await ask({ title: t("deleteScheduleTitle", { name: schedule.name }), message: t("deleteScheduleBody"), confirm: t("delete"), destructive: true }) !== "confirm") return;
        await api(base, { method: "DELETE" }).then(refresh, failed);
      } },
    ])));
}

const schedulesPast = { open: false, shown: 20 };
export async function renderSchedules(context: PageHost) {
  if (context.route() !== "schedules") return;
  if (!context.main.querySelector(".schedules-page")) loading(context, t("schedules"));
  let schedules: ScheduleRow[];
  try { schedules = await loadSchedules(); } catch (error) { failure(context, t("schedules"), error); return; }
  if (context.route() !== "schedules") return;
  const refresh = () => void renderSchedules(context);
  const restore = keepFocus(context.main), current = schedules.filter(schedule => taskPhase(schedule) === "live"), line = (schedule: ScheduleRow) => scheduleListRow(schedule, refresh);
  context.main.replaceChildren(context.topbar(t("schedules")), h("div", { className: "page schedules-page", "data-testid": "schedules-page" },
    current.length ? h("div", { className: "group" }, ...current.map(line))
      : h("div", { className: "empty-state compact", "data-testid": "schedules-empty" }, icon("clock", 28), h("h2", {}, t("noSchedules")), h("p", { className: "muted" }, t("noSchedulesBody"))),
    taskHistory(schedules, schedulesPast, "schedules-history", line)));
  restore();
}
