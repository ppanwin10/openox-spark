// Decision 0105 (step 4, 4c; decision 0117): the person's own skills merged back by difference, on a computer with OPENOX_COMBINE_DIFFERENCE, from a device
// whose manifest lists `skills` in `merges`. A skill's mark is the skill here it went to, the device's fingerprint then and the skill here's after the merge
// (Combine's fingerprint, resources included). A skill changed only on the device updates the one here, as a Profile operation in phases under the skills'
// lock; changed here too, or not this Profile's (bundled, or a repository's), the device's version comes as a copy, `{name}-from-{device}`; deleted here,
// it stays deleted. A skill a run is using isn't updated: it's left for the next merge, which plans it again. Undo puts the skill's files from before
// back, while it's still the update's and no run is using it.
import type { LinuxProfile } from "@openox/agent/linux";
import { skillFingerprint, type SkillItem } from "./combine-format";
import { hasProfileSkill, profileFiles, serializeSkill, skillOfFiles, type ResolvedSkill, type SkillContent } from "./skills-files";

type Files = Record<string, string>;
const learnedFile = "references/learned.json";
const withoutLearned = (files: Files): Files => Object.fromEntries(Object.entries(files).filter(([path]) => path !== learnedFile));
/** Where a skill's files from before an update are kept: Profile content (in its inventory, its export and Reset), until its import's Undo or its 7 days
 * end. */
export const beforeImage = (importId: string, name: string) => `combine/before/${importId}/${name}`;
export const beforeImages = "combine/before";
/** The device's version of a skill under its name here: its SKILL.md and resources, without its learned.json (this computer's stays). */
export const deviceFiles = (skill: SkillContent, name: string): Files => withoutLearned({ ...skill.resources, "SKILL.md": serializeSkill({ ...skill, name }) });

/** What a merge by difference does with one of the device's skills (by its item): update the skill here (`name`, while its fingerprint is `ancestor`;
 * `earlier`: one brought before 4c, which has no mark yet); only mark one brought before 4c and unchanged on the device since (`mark`, where that merge
 * left it); or mark one deleted here, which stays deleted (`gone`). A new skill, or a copy, is added as Combine adds one. */
export type SkillStep = { step: "update" | "mark" | "gone"; name?: string; ancestor?: string; earlier?: true };
/** A skill's mark: the skill here (`id`), and the device's fingerprint and the skill here's (`digest`); `gone`, deleted here. */
export type SkillMark = { id?: string; gone?: true; digest?: { device: string; here: string | null } };
/** The update at work, in the commit's journal: the device's item, the skill here, its files before, its fingerprint before and the device's, and the
 * phase it reached. */
export type SkillUpdate = { source: string; name: string; image: string; before: string; after: string; phase: "saved" | "written" };

/** Plans the device's skills by their marks: unchanged since (the device's fingerprint is the mark's), nothing; changed on the device, an update of the
 * skill here when it's this Profile's and unchanged since, otherwise a copy; deleted here, nothing, listed once (until it changes on the device again).
 * One brought before 4c (its import's entry, no mark) counts from the fingerprint that entry saved, never what's here now; without one, it's new: kept once
 * when a skill here has the same steps, otherwise added. What an Undo took back after the mark stays out unless it changed on the device since, or the
 * device asks for it again. */
export function planSkills(items: SkillItem[], here: { markOf(source: string): { mark?: SkillMark; back?: SkillMark; undone?: number }; taken(source: string): boolean;
  again: boolean; earlier: ReadonlyMap<string, { name: string; fingerprint: string }>; catalog: ResolvedSkill[]; names: Set<string>; free(name: string): string }) {
  const steps: Record<string, SkillStep> = {}, added: (SkillItem & { as?: string; changed?: true })[] = [], already: string[] = [];
  const also: { here: string; source: string }[] = [], updates: string[] = [], gone: string[] = [], brought: string[] = [];
  const takenBack: { kind: string; id: string; title: string; at: number }[] = [];
  const add = (item: SkillItem, changed: boolean) => {
    const as = here.free(item.name);
    here.names.add(as);
    added.push({ ...item, ...as !== item.name ? { as } : {}, ...changed ? { changed: true as const } : {} });
  };
  for (const item of items) {
    const { mark, back, undone } = here.markOf(item.id), before = mark ? undefined : here.earlier.get(item.id);
    if (here.again && here.taken(item.id)) brought.push(item.id);
    const prior = mark ? mark.digest?.device : before?.fingerprint;
    const changed = item.fingerprint !== prior && (!back || item.fingerprint !== back.digest?.device);
    if (mark?.gone) { if (changed) { gone.push(item.id); steps[item.id] = { step: "gone" }; } continue; }
    if (prior !== undefined && !changed) {
      if (back && item.fingerprint !== prior) takenBack.push({ kind: "skill", id: item.id, title: item.name, at: undone! });
      else if (before) steps[item.id] = { step: "mark", name: before.name, ancestor: before.fingerprint };
      already.push(item.id);
      continue;
    }
    if (prior === undefined && back && item.fingerprint === back.digest?.device) { takenBack.push({ kind: "skill", id: item.id, title: item.name, at: undone! }); continue; }
    const same = here.catalog.find(skill => skillFingerprint(skill) === item.fingerprint);
    if (same) { already.push(item.id); also.push({ here: same.name, source: item.id }); continue; }
    if (prior === undefined) { add(item, false); continue; }
    const name = mark?.id ?? before!.name, ancestor = mark ? mark.digest?.here ?? undefined : before!.fingerprint, skill = here.catalog.find(entry => entry.name === name);
    if (!here.names.has(name)) { gone.push(item.id); steps[item.id] = { step: "gone" }; continue; }
    if (skill?.owner.kind === "profile" && ancestor !== undefined && skillFingerprint(skill) === ancestor) {
      updates.push(item.id);
      steps[item.id] = { step: "update", name, ancestor, ...mark ? {} : { earlier: true as const } };
      continue;
    }
    add(item, skill?.owner.kind === "profile");
  }
  return { steps, added, already, also, updates, gone, brought, takenBack };
}

/** One of this Profile's skills as it is: its files and its fingerprint (null when it doesn't read as a skill); none when it isn't here. */
async function profileSkill(profile: LinuxProfile, name: string) {
  if (!await hasProfileSkill(profile, name)) return undefined;
  const files = await profileFiles(profile, `skills/${name}`).catch(() => undefined);
  let fingerprint: string | null = null;
  try { if (files) fingerprint = skillFingerprint(skillOfFiles(files, name)); } catch { fingerprint = null; }
  return { files: files ?? {}, fingerprint };
}
/** A skill's files replaced by `files` in one operation, its learned.json kept; false, with nothing written, when a run began using it meanwhile. */
const replaced = (profile: LinuxProfile, name: string, current: Files, files: Files) => profile.replaceDocuments(
  Object.entries(files).map(([path, text]) => ({ path: `skills/${name}/${path}`, text })),
  Object.keys(current).filter(path => path !== learnedFile && !(path in files)).map(path => `skills/${name}/${path}`), () => !profile.skillInUse(name));
/** Whether an update's files from before are kept (its SKILL.md there). */
const kept = (profile: LinuxProfile, image: string) => profile.statFile(`${image}/SKILL.md`).then(() => true, () => false);

/** A skill here updated with the device's version (`files`), under the skills' lock, while its full fingerprint is still the one planned from (`before`):
 * - `saved`: its files from before, all but learned.json, kept at `image`, written once (never again on a replay, unless they've gone meanwhile);
 * - `written`: its files replaced by the device's in one operation, its learned.json and its on/off state this computer's.
 * A restart resumes at the phase recorded. `written`; `gone`, deleted here; `inUse`, a run is using it (its steps read, its scripts still to run), so it
 * isn't touched now and a run never mixes the old steps with new scripts; `copy` when it changed here since (a resource only too), or isn't what its
 * phase expects: it's left as it is, and the device's version comes as a copy instead. */
export async function updateSkill(profile: LinuxProfile, update: Omit<SkillUpdate, "phase">, files: Files,
  journal: { get(): SkillUpdate | undefined; set(value: SkillUpdate): Promise<void> }) {
  return await profile.skillsLock(async (): Promise<"written" | "copy" | "gone" | "inUse"> => {
    const state = journal.get();
    if (state?.phase === "written") return "written";
    const skill = await profileSkill(profile, update.name);
    if (!skill) return "gone";
    if (state && skill.fingerprint === update.after) { await journal.set({ ...state, phase: "written" }); return "written"; }
    if (skill.fingerprint !== update.before) return "copy";
    if (profile.skillInUse(update.name)) return "inUse";
    if (!state || !await kept(profile, update.image)) {
      await profile.removeFile(update.image).catch(() => {});
      for (const [path, text] of Object.entries(withoutLearned(skill.files))) await profile.writeFile(`${update.image}/${path}`, text);
      await journal.set({ ...update, phase: "saved" });
    }
    if (!await replaced(profile, update.name, skill.files, files)) return "inUse";
    await journal.set({ ...update, phase: "written" });
    return "written";
  });
}

/** Where an update's skill is now: still the update's, back as it was before (put back before a restart, or never written), changed since, or gone. */
export async function skillState(profile: LinuxProfile, update: { name: string; before: string; after: string }) {
  const skill = await profileSkill(profile, update.name);
  return !skill ? "gone" : skill.fingerprint === update.after ? "updated" : skill.fingerprint === update.before ? "before" : "changed";
}

/** Undo of an update, under the skills' lock: while the skill is still the update's and no run is using it, its files from before come back from `image`
 * in one operation, its learned.json and on/off state kept. `restored` (also when it was before already), `stays` (changed since, or its files from
 * before are gone), `inUse`, or `gone`. */
export async function restoreSkill(profile: LinuxProfile, update: { name: string; image: string; before: string; after: string }) {
  return await profile.skillsLock(async (): Promise<"restored" | "stays" | "inUse" | "gone"> => {
    const skill = await profileSkill(profile, update.name);
    if (!skill) return "gone";
    if (skill.fingerprint === update.before) return "restored";
    if (skill.fingerprint !== update.after) return "stays";
    if (profile.skillInUse(update.name)) return "inUse";
    const image = await profileFiles(profile, update.image).catch(() => undefined);
    if (!image?.["SKILL.md"]) return "stays";
    return await replaced(profile, update.name, skill.files, withoutLearned(image)) ? "restored" : "inUse";
  });
}
