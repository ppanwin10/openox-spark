import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Where Git keeps what it knows of the project a folder is in; undefined where there is none. */
function placeOf(folder: string): string | undefined {
  for (let at = folder; ; at = dirname(at)) {
    const place = join(at, ".git");
    if (existsSync(place)) {
      if (!statSync(place).isFile()) return place;
      const own = resolve(at, /^gitdir: (.+)$/m.exec(readFileSync(place, "utf8"))![1]!.trim()), shared = join(own, "commondir");
      return existsSync(shared) ? resolve(own, readFileSync(shared, "utf8").trim()) : own;
    }
    // A folder can be such a place itself.
    if (existsSync(join(at, "HEAD")) && existsSync(join(at, "objects")) && existsSync(join(at, "refs"))) return at;
    if (at === dirname(at)) return undefined;
  }
}
/** Decision 0298: where the commits of the project in this folder go, by the names it has for those places. Empty where its settings can't be read, or could send them somewhere else than they say. */
export function remotesOf(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  try {
    const place = placeOf(folder);
    if (!place) return found;
    const settings = readFileSync(join(place, "config"), "utf8");
    if (/insteadof|^\s*\[include/im.test(settings)) return found;
    for (const [, name, body] of settings.matchAll(/^\s*\[remote "([^"\\]+)"\][^\S\n]*\n((?:[^[\n].*\n?|\n)*)/gm)) {
      const url = /^\s*pushurl\s*=\s*(.+?)\s*$/im.exec(body!)?.[1] ?? /^\s*url\s*=\s*(.+?)\s*$/im.exec(body!)?.[1];
      if (url) found.set(name!, url);
    }
    return found;
  } catch { return new Map(); }
}
/** What a project's own settings can name for Git to run, by section and key; `mild`: what is there in ordinary projects. */
const runs = /^(?:core\.(?:fsmonitor|pager|sshcommand|gitproxy|askpass|editor|alternaterefscommand)|pager\..*|filter\..*\.(?:clean|smudge|process)|diff\.(?:external|.*\.(?:textconv|command))|merge\..*\.driver|include(?:if)?\..*|gpg\..*program|credential\..*helper|remote\..*\.(?:uploadpack|receivepack|vcs|proxy)|submodule\..*\.update|trailer\..*\.(?:command|cmd)|sequence\.editor|interactive\.difffilter)$/;
const mild = /^(?:true|false|yes|no|0|1|"?git[ -]lfs\b[^;&|`$]*"?|checkout|rebase|merge|none|osxkeychain|store|cache|less|cat|)$/;
/** Decision 0298: whether this project makes Git run other programs: by its own settings, whatever Git is asked, or (`hooks`) through what stands there to be run when something is committed or fetched. Where it can't be read, it may. */
export function gitRuns(folder: string, hooks = false): boolean {
  try {
    const place = placeOf(folder);
    if (!place) return false;
    for (const file of ["config", "config.worktree"]) {
      if (!existsSync(join(place, file))) continue;
      let section = "";
      for (const line of readFileSync(join(place, file), "utf8").replace(/\\\n/g, "").split("\n")) {
        const [, name, part, rest = ""] = /^\s*\[\s*([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/.exec(line) ?? [];
        if (name) section = `${name.toLowerCase()}.${part === undefined ? "" : `${part}.`}`;
        const [, key, value = ""] = /^\s*([\w-]+)\s*(?:=\s*(.*?))?\s*$/.exec(name ? rest : line) ?? [];
        if (!key) continue;
        const set = `${section}${key.toLowerCase()}`;
        if (!hooks && runs.test(set) && !mild.test(value) || hooks && set === "core.hookspath") return true;
      }
    }
    return hooks && existsSync(join(place, "hooks")) && readdirSync(join(place, "hooks")).some(name => { if (name.endsWith(".sample")) return false; try { accessSync(join(place, "hooks", name), constants.X_OK); return true; } catch { return false; } });
  } catch { return true; }
}
