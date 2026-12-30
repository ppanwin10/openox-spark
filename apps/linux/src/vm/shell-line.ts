/** Decision 0298: what a line would do, so that what only looks runs without a card, and what deletes, installs, changes settings or sends is said in one sentence. What can't be read for certain never
 * counts as only looking. */
import { all as everything, atHome, git, github, onlyLooks, readsAnything, scripted, secretIn, touchy, understood, wary } from "./shell-looks";
import { commandsIn, filled, home, operands, parentOf, pathOf, plain, runOf, short, texts, Unreadable, type Args, type Run, type Simple, type Word } from "./shell-parse";
import { clears, gitWords, inert, lasting, letsRun, localWork, mildSetting, publishes, putsFiles, removes, runsProject, setsMatter, strongSetting } from "./shell-work";

/** Whether everything in a line only shows something. */
export const readsOnly = (line: string) => effectOf(line).kind === "look";
/** Decision 0310: whether it does so with what is on this computer alone. What asks a server anything, be it only for a name, could carry out what was read before. */
export function staysHere(line: string) {
  if (/\/inet6?\/|\/dev\/(?:tcp|udp)\/|(?:^|[\s"'=(<])\/(?:net|Network|home)\//.test(line)) return false;
  let commands: Simple[];
  try { commands = commandsIn(line); } catch (error) { if (error instanceof Unreadable) return false; throw error; }
  return commands.every(simple => {
    const run = runOf(simple);
    if (!run) return !simple.words.length;
    return atHome.has(run.program) || run.program === "git" && /^(?:log|status|diff|show|branch|tag|ls-files|blame|shortlog|rev-parse|describe|grep)$/.test(gitWords(run.args).words[0]?.text ?? "");
  });
}

type Told = { does: string; then: string; zh: { does: string; then: string } };
/** `scope`: what approving it covers for the rest of the request, besides this once. */
export type Effect = Told & { kind: "delete" | "install" | "settings" | "admin" | "send" | "secret" | "stop"; scope?: string };
/** `runs`: it runs code of the project it is in. `puts`: it puts something into files, which may be such code. `makes`: files that weren't there before. */
/** `at`: the folder of that project, where it is known. `brings`: the folders into which something comes from elsewhere. */
export type Reading = Put & ({ kind: "look" } | { kind: "work"; makes?: string[] } | Told & { kind: "unknown" } | Effect);
/** `own`: that it runs such a project is said in the words already. */
type Put = Partial<Project> & { also?: Project[]; own?: true; puts?: true; brings?: string[] };
type Project = { runs: string; at?: string };
const names = (items: string[], and: string, comma: string, more: (count: number) => string) => items.length < 2 ? items[0] ?? "" : items.length > 3 ? `${items.slice(0, 2).join(comma)}${more(items.length - 2)}` : `${items.slice(0, -1).join(comma)}${and}${items.at(-1)}`;
const listed = (items: string[]) => ({ en: names(items, " and ", ", ", count => ` and ${count} more`), zh: names(items, " 和 ", "、", count => ` 等 ${count + 2} 项`) });
const gone = { then: "It doesn't go to the Trash, so it can't be brought back.", zh: "不经过废纸篓，删了就找不回来。" };
const broad = /^(?:~|\/|~\/(?:Documents|Desktop|Downloads|Library|Pictures|Movies|Music|Applications|Public)|\/(?:Users|Applications|System|Library|usr|etc|var|private|Volumes|opt|bin|sbin|tmp|home|root)|\/Users\/[^/]+|\/home\/[^/]+|\/private\/(?:tmp|var|etc)|\/usr\/local|\/opt\/homebrew)$/;
/** What can be made again: only there does one approval cover more deleting. */
const throwaway = /(?:^|\/)(?:\.?caches?|DerivedData|node_modules|__pycache__|\.pytest_cache|\.next|\.turbo|\.gradle|\.build|build|dist|out|target|coverage|logs?|te?mp|\.Trash)(?:\/|$)/i;
const inside = (place: string | undefined) => place === undefined ? { en: " in the current folder", zh: "当前文件夹里的 " } : place === "~" ? { en: " in your home folder", zh: "你的个人文件夹里的 " } : { en: ` in ${place}`, zh: `${place} 里的 ` };

function removal(targets: Args, place: string | undefined, fed: boolean): Effect {
  const paths = targets.map(word => ({ word, path: pathOf(word, place) }));
  if (fed || !targets.length || targets.some(word => !word.sure)) return { kind: "delete", does: "Delete files it works out as it runs.", then: gone.then, zh: { does: "删除运行时才能确定的一些文件。", then: gone.zh } };
  const parents = new Set(paths.map(({ path }) => path === undefined ? undefined : parentOf(path))), parent = parents.size === 1 ? [...parents][0] : undefined, somewhere = parents.size > 1;
  const everything = targets.length === 1 && /(?:^|\/)(?:\.?\*|\.)$/.test(targets[0]!.text), match = targets.length === 1 && /[*?[]/.test(targets[0]!.text) && !everything;
  const where = everything && paths[0]!.path !== undefined && targets[0]!.text.endsWith(".") ? paths[0]!.path : parent, at = inside(where), scope = where !== undefined && !broad.test(where) && !/[*?[]/.test(where) && throwaway.test(where) ? where : undefined;
  const items = listed(targets.map(({ text }) => somewhere ? text : text.replace(/\/+$/, "").split("/").at(-1)!));
  const does = everything ? `Delete everything${at.en}.` : match ? `Delete files that match ${items.en}${at.en}.` : somewhere ? `Delete ${items.en}.` : `Delete ${items.en}${at.en}.`;
  const zh = everything ? `删除${where === undefined ? "当前文件夹" : where === "~" ? "你的个人文件夹" : ` ${where} `}里的所有内容。` : match ? `删除${at.zh.startsWith("/") || at.zh.startsWith("~") ? " " : ""}${at.zh.trimEnd()}名字符合 ${items.zh} 的文件。` : somewhere ? `删除 ${items.zh}。` : `删除${/^[/~]/.test(at.zh) ? " " : ""}${at.zh}${items.zh}。`;
  return { kind: "delete", does, then: gone.then, ...scope && !somewhere ? { scope } : {}, zh: { does: zh, then: gone.zh } };
}
const managers = new Map(Object.entries({ brew: "Homebrew", npm: "npm", pnpm: "pnpm", yarn: "yarn", bun: "bun", pip: "pip", pip3: "pip", gem: "gem", cargo: "cargo", apt: "apt", "apt-get": "apt", dnf: "dnf", yum: "yum", pacman: "pacman", port: "MacPorts", mas: "mas", uv: "uv", pipx: "pipx", go: "go", snap: "snap", poetry: "poetry", pipenv: "pipenv", bundle: "bundler", pod: "CocoaPods", conda: "conda" }));
const project = new Set(["npm", "pnpm", "yarn", "bun", "poetry", "pipenv", "bundle", "pod"]);
const hostOf = (text: string) => /^(?:https?|ftp):\/\/(?:[^/@]*@)?([^/:?#]+)/i.exec(text)?.[1] ?? /^(?:[^/@\s]+@)?([\w.-]+\.[\w.-]+|localhost)(?::|$)/.exec(text)?.[1];
const leaves = (does: string, zh: string, host: string | undefined, then = "What is sent leaves this computer.", after = "发出去的内容会离开这台电脑。"): Effect => ({ kind: "send", does, then, ...host ? { scope: host } : {}, zh: { does: zh, then: after } });
const changes = (does: string, zh: string, scope?: string, then = "It stays that way until it's changed back.", after = "会一直保持，直到改回来。"): Effect => ({ kind: "settings", does, then, ...scope ? { scope } : {}, zh: { does: zh, then: after } });
const githubNouns: Record<string, [string, string]> = { pr: ["pull request", "拉取请求"], issue: ["issue", "议题"], release: ["release", "发布"], repo: ["repository", "仓库"], gist: ["gist", "代码片段"], workflow: ["workflow", "工作流"], run: ["run", "运行"], label: ["label", "标签"] };
const githubVerbs: Record<string, [string, string]> = { create: ["Create", "新建"], merge: ["Merge", "合并"], close: ["Close", "关闭"], reopen: ["Reopen", "重新打开"], comment: ["Comment on", "评论"], edit: ["Change", "修改"], review: ["Review", "评审"], delete: ["Delete", "删除"], rerun: ["Run again", "重新运行"], upload: ["Upload to", "上传到"], run: ["Start", "启动"] };
/** Where something is sent, as people write it: without the way there, a name, a password or what every address of the kind ends with. */
const addressOf = (url: string) => /^(?:[~/]|\.\.?\/)/.test(url) ? short(url) : url.replace(/^[a-z][\w+.-]*:\/\//i, "").replace(/^[^/@]*@/, "").replace(/^([\w.-]+):(?:\d+(?=\/))?\/?/, "$1/").replace(/(?:\.git)?\/*$/, "");
/** Apps by the names people know, where their settings have another. */
const appNames: Record<string, [string, string]> = { "com.apple.dock": ["the Dock", "程序坞"], "com.apple.finder": ["Finder", "访达"], "com.apple.screencapture": ["Screenshot", "截屏"], "com.apple.menuextra.clock": ["the menu bar clock", "菜单栏时钟"], "com.apple.controlcenter": ["Control Center", "控制中心"],
  "com.apple.windowmanager": ["windows and Stage Manager", "窗口和台前调度"], "com.apple.screensaver": ["the screen saver", "屏幕保护程序"], "com.apple.universalaccess": ["Accessibility", "辅助功能"], "com.apple.softwareupdate": ["Software Update", "软件更新"], "com.apple.spaces": ["desktop spaces", "多个桌面"],
  "com.apple.applemultitouchtrackpad": ["the trackpad", "触控板"], "com.apple.driver.applebluetoothmultitouch.trackpad": ["the trackpad", "触控板"], "com.apple.hitoolbox": ["keyboard input", "键盘输入"], "com.apple.terminal": ["Terminal", "终端"], "com.apple.safari": ["Safari", "Safari"], "-g": ["macOS", "macOS"], "-globaldomain": ["macOS", "macOS"], nsglobaldomain: ["macOS", "macOS"] };
const appOf = (domain: string): [string, string] => { const own = /^[\w-]+(?:\.[\w-]+)*\.([A-Z][\w-]*)$/.exec(domain)?.[1] ?? domain; return appNames[domain.toLowerCase()] ?? [own, own]; };
/** With a space beside what isn't Chinese. */
const beside = (text: string) => /^[\x21-\x7e]/.test(text) ? ` ${text}` : text, around = (text: string) => `${beside(text)}${/[\x21-\x7e]$/.test(text) ? " " : ""}`;
const showing = (does: string, zh: string, scope?: string): Effect => ({ kind: "secret", does, then: "Keys or passwords may be among it, and the model sees it.", ...scope ? { scope } : {}, zh: { does: zh, then: "里面可能有密钥或密码，模型也会看到。" } });
const settles = () => changes("Put something where it takes effect by itself.", "把内容放到会自动生效的地方。");
const languages = /^(?:(?:ba|z|da|fi|k|c|tc)?sh|python[\d.]*|node|perl|ruby|php|lua|deno|bun|osascript|swift)$/;
/** What a program that can't be judged is called: the script it runs, or itself. */
function calledOf(run: Run | undefined, simple: Simple) {
  const head = simple.words[0];
  if (!run) return head?.sure ? head.text.split("/").at(-1)! : undefined;
  if (!run.args.length) return run.program;
  if (!languages.test(run.program)) return run.program;
  const first = run.args.find(word => !word.text.startsWith("-") && !/^(?:run|test|eval)$/.test(word.text));
  return run.args.some(word => /^(?:-[a-zA-Z]*[ceEr]|-p|--eval|--print|eval)$/.test(word.text)) || !first?.sure || first.text.length > 60 || /[\s()]/.test(first.text) ? "" : first.text.split("/").at(-1)!;
}
const guess = { then: "OpenOx can't tell from here what it will do.", zh: "从这里看不出它会做什么。" };
/** `called` undefined: the line can't be read at all; "": a program written on the line itself. */
function unknown(called: (string | undefined)[]): Told & { kind: "unknown" } {
  const named = [...new Set(called)], some = listed(named.filter((name): name is string => !!name));
  if (named.includes(undefined) || !named.length) return { kind: "unknown", does: "Run a command that OpenOx can't read.", then: "Look at it before you approve.", zh: { does: "运行一条 OpenOx 看不懂的命令。", then: "批准前请先看一眼命令。" } };
  return !some.en ? { kind: "unknown", does: "Run a short program written in the command itself.", then: guess.then, zh: { does: "运行一段写在命令里的小程序。", then: guess.zh } }
    : { kind: "unknown", does: `Run ${some.en}.`, then: guess.then, zh: { does: `运行 ${some.zh}。`, then: guess.zh } };
}
/** Decision 0298: running a project asks after something was put into it in the same request, which it may run (`just`), after something came into it from elsewhere (`lately`), and where nobody asked for it just then
 * or the project isn't one of the person's own, as in a temporary folder. */
export const runsProjectCode = (program: string, why: "just" | "lately" | "code" = "just"): Told & { kind: "unknown" } => { const then = { just: ["It may run what was put there just before.", "可能会运行刚才放进去的内容。"], lately: ["It may run what came from the internet lately.", "可能会运行最近从网上下载的内容。"], code: ["It runs the code that is in it.", "会运行项目里的代码。"] }[why] as [string, string];
  return { kind: "unknown", does: `Run this project with ${program}.`, then: then[0], zh: { does: `用 ${program} 运行这个项目。`, then: then[1] } }; };
const local = localWork(scripted), deploys = new Set("twine vercel netlify fly flyctl firebase wrangler heroku surge railway eas fastlane".split(" "));

/** The same for a line that does something else as well. */
export const alsoRuns = <T extends Told>(told: T, program: string): T & { scope?: undefined } => ({ ...told, does: `${told.does} It also runs this project with ${program}.`, zh: { ...told.zh, does: `${told.zh.does}另外还会用 ${program} 运行这个项目。` }, scope: undefined });
/** What becomes of a file that may hold keys, or of a name that does. */
function keys(secret: Word | true, program: string | undefined): Effect {
  const file = secret === true ? undefined : secret.text.split("/").filter(Boolean).at(-1), moves = program === "mv";
  if (secret !== true && everything.test(secret.text) && /^(?:cp|rsync|ditto|zip|tar)$/.test(program ?? "")) return { kind: "secret", does: "Copy everything in your home folder.", then: "Keys, passwords and messages are among it.", zh: { does: "复制你个人文件夹里的所有内容。", then: "里面有密钥、密码和消息记录。" } };
  if (file && /^(?:cp|mv|ln|rsync|ditto|zip|tar|gzip|git)$/.test(program ?? "")) return { kind: "secret", does: `${moves ? "Move" : "Copy"} a file that may hold keys or passwords: ${file}.`, then: "Whoever can open the copy can read it.", zh: { does: `${moves ? "移动" : "复制"}可能存有密钥或密码的文件：${file}。`, then: "能打开副本的人都能看到里面的内容。" } };
  return { kind: "secret", does: file ? `Read a file that may hold keys or passwords: ${file}.` : "Show a key or password this terminal knows.", then: "What is in it shows on the screen, and the model sees it.", zh: { does: file ? `读取可能存有密钥或密码的文件：${file}。` : "显示这个终端里保存的密钥或密码。", then: "内容会显示在屏幕上，模型也会看到。" } };
}
/** What runs a tool of the project under another name: `npx vitest` where the project has it, `uv run pytest`, the project's own Gradle. */
function throughOf(simple: Simple, place: string | undefined, there: There | undefined): Run | undefined {
  const run = runOf(simple), [head, ...rest] = simple.words;
  if (!run) return head?.sure && head.text === "./gradlew" ? { program: "gradle", args: rest, fed: false } : undefined;
  const [first, second, ...more] = run.args;
  if (/^(?:npx|bunx|pnpx)$/.test(run.program) && first?.sure && /^[\w-]+$/.test(first.text) && place !== undefined && there?.(`${place}/node_modules/.bin/${first.text}`)) return { ...run, program: first.text, args: run.args.slice(1) };
  if (/^(?:uv|poetry|pipenv)$/.test(run.program) && first?.text === "run" && second?.sure && /^(?:pytest|ruff|black|mypy|pyright)$/.test(second.text)) return { ...run, program: second.text, args: more };
  return run;
}
/** What a program does that the person should decide on; undefined where it is none of these. */
function effectFor(run: Run, place: string | undefined, fetched: string | undefined, line: string, { remotes, there }: Known): Effect | undefined {
  const { program, args, fed } = run, words = texts(args), [verb = "", ...after] = words, rest = operands(args), tail = operands(args.slice(1)), manager = managers.get(program);
  if (/^(?:sudo|doas|su)$/.test(program)) {
    const inner = rest[0]?.text.split("/").at(-1);
    return { kind: "admin", does: inner && program !== "su" ? `Run ${inner} as the administrator.` : "Become the administrator in this terminal.", then: "It can change anything on this computer.", zh: { does: inner && program !== "su" ? `用管理员身份运行 ${inner}。` : "在这个终端里切换成管理员。", then: "它可以改动这台电脑上的任何东西。" } };
  }
  if (/^(?:rm|rmdir|unlink|srm|shred|rimraf|del-cli)$/.test(program)) return removal(rest, place, fed);
  if (/^(?:trash|trash-put)$/.test(program)) { const found = removal(rest, place, fed); return { ...found, does: found.does.replace(/^Delete (.*)\.$/, "Move $1 to the Trash."), then: "It can still be brought back from the Trash.", zh: { does: found.zh.does.replace(/^删除(.*)。$/, (_, what: string) => `把${what}${/[\x21-\x7e]$/.test(what) ? " " : ""}移到废纸篓。`), then: "还可以从废纸篓里找回来。" } }; }
  if (/^(?:find|fd)$/.test(program) && words.some(word => /^-(?:delete|exec|execdir|ok|okdir)$|^-[xX]$|^--exec/.test(word))) {
    const removes = words.some(word => word === "-delete" || /^(?:\S*\/)?(?:rm|unlink|shred|rmdir)$/.test(word));
    if (!removes) return undefined;
    const root = args[0] && !args[0].text.startsWith("-") ? args[0] : undefined, pattern = words[words.findIndex(word => /^-i?name$/.test(word)) + 1], path = root && pathOf(root, place), where = path ?? (root?.text === "." ? place : undefined);
    const at = inside(where), named = pattern && words.some(word => /^-i?name$/.test(word)) ? pattern : undefined;
    return { kind: "delete", does: named ? `Delete files that match ${named}${at.en}.` : `Delete files it finds${at.en}.`, then: gone.then, ...where !== undefined && !broad.test(where) && throwaway.test(where) && root?.sure ? { scope: where } : {}, zh: { does: named ? `删除 ${at.zh.trim()}名字符合 ${named} 的文件。` : `删除 ${at.zh.trim()}找到的文件。`, then: gone.zh } };
  }
  if (program === "xcrun" && verb === "simctl" && /^(?:delete|erase)$/.test(after[0] ?? "")) {
    const which = listed(texts(args.slice(2))), erase = after[0] === "erase";
    return { kind: "delete", does: `${erase ? "Erase" : "Delete"} the simulator ${which.en}.`, then: erase ? "The apps and data in it are lost." : "It can't be brought back.", zh: { does: `${erase ? "抹掉" : "删除"}模拟器 ${which.zh}。`, then: erase ? "里面的 App 和数据都会丢失。" : "删了就找不回来。" } };
  }
  if (program === "git") {
    const spoken = words.findIndex(word => /^(?:-[a-z]*m|--message.*)$/.test(word)), plainly = spoken < 0 ? words : words.slice(0, spoken), sub = plainly.find(word => !word.startsWith("-") && word !== ".") ?? "";
    if (sub === "push") {
      const named = tail[0]?.text, all = place === undefined ? undefined : remotes?.(place.replace(/^~/, home)), url = named ? all?.get(named) ?? (/[/:]/.test(named) ? named : undefined) : all?.size === 1 ? [...all.values()][0] : undefined;
      const known = url && plain(tail) ? addressOf(url) : undefined, force = plainly.some(word => /^(?:-f|--force|--delete|-d|--mirror)/.test(word) || /^:/.test(word));
      const to = known ?? `its remote repository${named ? ` (${named})` : ""}`, zh = known ?? `远程仓库${named ? `（${named}）` : ""}`;
      return force ? { kind: "delete", does: `Replace or delete what is on ${to}.`, then: "Work that is only there is lost.", zh: { does: `覆盖或删除${around(zh)}上的内容。`, then: "只存在那里的改动会丢失。" } }
        : { kind: "send", does: `Send this project's commits to ${to}.`, then: "Anyone with access there can see them.", scope: `git ${known ?? named ?? "remote"}`, zh: { does: `把这个项目的提交推送到${beside(zh)}。`, then: "能访问那里的人都会看到。" } };
    }
    if (sub === "reset" && plainly.includes("--hard") || sub === "checkout" && (plainly.some(word => word === "--" || word === "." || word === "-f") || tail.some(word => /[a-z]\w*\.[A-Za-z]{1,5}$/.test(word.text)) || !plainly.some(word => /^(?:-[bBtd]|--(?:track|orphan|detach).*)$/.test(word)) && (tail.length > 1 || !!there && !!tail[0]?.sure && !!there(pathOf(tail[0], place) ?? ""))) || sub === "restore" && !plainly.includes("--staged") || sub === "switch" && plainly.some(word => /^(?:-f|--force|--discard-changes)$/.test(word)))
      return { kind: "delete", does: "Throw away changes in this project that aren't committed.", then: "They can't be brought back.", zh: { does: "丢掉这个项目里还没提交的改动。", then: "丢掉就找不回来。" } };
    if (sub === "clean" && plainly.some(word => /^-[a-z]*f|^--force/.test(word))) return { kind: "delete", does: "Delete files in this project that Git doesn't keep.", then: gone.then, zh: { does: "删除这个项目里 Git 没有管理的文件。", then: gone.zh } };
    if (sub === "stash" && /^(?:drop|clear)$/.test(plainly.at(plainly.indexOf("stash") + 1) ?? "")) return { kind: "delete", does: "Throw away changes set aside in this project.", then: "They can't be brought back.", zh: { does: "丢掉这个项目里暂存的改动。", then: "丢掉就找不回来。" } };
    if (/^(?:branch|tag|worktree|remote)$/.test(sub) && plainly.some(word => /^(?:-[dD]|--delete|remove|rm|prune)$/.test(word))) { const which = listed(tail.map(word => word.text).filter(word => word !== sub && !/^(?:remove|rm|prune)$/.test(word)));
      return { kind: "delete", does: `Delete the ${sub} ${which.en} in this project.`.replace("  ", " "), then: "What is only there is lost.", zh: { does: `删除这个项目里的${{ branch: "分支", tag: "标签", worktree: "工作目录", remote: "远程地址" }[sub]} ${which.zh}。`, then: "只存在那里的内容会丢失。" } }; }
    if (sub === "rm") return { ...removal(tail, place, fed) };
    if (sub === "remote" && /^(?:set-url|rename)$/.test(plainly.at(plainly.indexOf("remote") + 1) ?? "")) return changes("Change where this project's commits go.", "修改这个项目的提交推送到哪里。");
    if (sub === "config" && !git(args)) return changes("Change a Git setting.", "修改 Git 的一项设置。", "Git");
    return undefined;
  }
  if (program === "pbcopy") return { kind: "delete", does: "Replace what was last copied.", then: "What was copied before is lost.", zh: { does: "替换剪贴板里的内容。", then: "之前复制的内容会丢失。" } };
  if (program === "gh" && !github(args) && !/^(?:repo clone|pr checkout|run download|release download)$/.test(`${verb} ${after[0] ?? ""}`)) {
    if (verb === "auth") return { kind: "secret", does: "Show or change the GitHub sign-in on this computer.", then: "What it prints shows on the screen, and the model sees it.", zh: { does: "显示或更改这台电脑上的 GitHub 登录信息。", then: "输出会显示在屏幕上，模型也会看到。" } };
    const noun = githubNouns[verb], act = githubVerbs[after[0] ?? ""];
    if (after[0] === "delete" || verb === "api" && words.some(word => /delete/i.test(word))) return { kind: "delete", does: noun ? `Delete a ${noun[0]} on GitHub.` : "Delete something on GitHub.", then: "It can't be brought back.", zh: { does: noun ? `删除 GitHub 上的${noun[1]}。` : "删除 GitHub 上的一项内容。", then: "删了就找不回来。" } };
    return leaves(noun && act ? `${act[0]} a ${noun[0]} on GitHub.`.replace("a issue", "an issue") : "Change something on GitHub.", noun && act ? `在 GitHub 上${act[1]}${noun[1]}。` : "在 GitHub 上做一项更改。", noun && act ? `GitHub ${verb} ${after[0]}` : undefined, "Others can see it and may be notified.", "别人能看到，也可能收到通知。");
  }
  if (program === "uv" && verb === "sync") return { kind: "install", does: "Install this project's packages with uv.", then: "It downloads code from the internet and may run what comes with it.", scope: "uv", zh: { does: "用 uv 安装这个项目需要的包。", then: "会从网上下载代码，安装时可能会运行其中的程序。" } };
  if (manager && /^(?:publish|push|deploy|release|yank)$/.test(verb) || deploys.has(program) && words.length) return leaves(`Publish from this computer with ${manager ?? program}.`, `用 ${manager ?? program} 从这台电脑发布内容。`, manager ?? program, "It becomes available to others.", "发布后别人就能用到。");
  if (manager && /^(?:uninstall|remove|rm|un|autoremove|purge|cleanup|prune)$/.test(program === "pipx" || program === "uv" ? verb : verb)) { const which = listed(tail.map(word => word.text));
    return which.en ? { kind: "delete", does: `Remove ${which.en} with ${manager}.`, then: "Programs that need it may stop working.", scope: manager, zh: { does: `用 ${manager} 卸载 ${which.zh}。`, then: "依赖它的程序可能会用不了。" } }
      : { kind: "delete", does: `Remove old downloads and packages with ${manager}.`, then: "They have to be downloaded again when needed.", scope: manager, zh: { does: `用 ${manager} 清掉旧的下载和软件包。`, then: "以后需要时要重新下载。" } }; }
  if (manager && /^(?:install|i|add|ci|reinstall|upgrade|update|tap|get|tool|sync)$/.test(verb) && !(program === "go" && verb !== "install" && verb !== "get") || project.has(program) && program === "yarn" && !verb) {
    const which = listed(tail.map(word => word.text === "." ? "" : word.text).filter(Boolean)), all = !which.en;
    return { kind: "install", does: project.has(program) && all ? `Install this project's packages with ${manager}.` : /^(?:upgrade|update)$/.test(verb) ? `Update ${which.en || "software"} with ${manager}.` : `Install ${which.en || "what this project lists"} with ${manager}.`, then: project.has(program) ? "It downloads code from the internet and may run what comes with it." : "It adds software to this computer.", scope: manager,
      zh: { does: project.has(program) && all ? `用 ${manager} 安装这个项目需要的包。` : /^(?:upgrade|update)$/.test(verb) ? `用 ${manager} 更新${which.zh ? ` ${which.zh}` : "软件"}。` : `用 ${manager} 安装${which.zh ? ` ${which.zh}` : "这个项目列出的内容"}。`, then: project.has(program) ? "会从网上下载代码，安装时可能会运行其中的程序。" : "会在这台电脑上装新的软件。" } };
  }
  if (/^(?:npx|bunx|pnpx|uvx)$/.test(program) || manager && /^(?:exec|x|dlx|init|create)$/.test(verb) && !!tail[0] && project.has(program) || program === "pipx" && verb === "run") { const which = (/^(?:npx|bunx|pnpx|uvx)$/.test(program) ? rest : tail)[0]?.text; if (which) return { kind: "install", does: `Download ${which} if it isn't here, and run it.`, then: "It can do anything your account can.", scope: `run ${which}`, zh: { does: `运行 ${which}，这里没有的话先下载。`, then: "它能做你的账号能做的任何事。" } }; }
  if (program === "installer" || program === "softwareupdate" || program === "xcode-select" && verb === "--install" || program === "xcodebuild" && words.some(word => /^-download/.test(word))) return { kind: "install", does: "Install software on this computer.", then: "It may need a restart, and can't always be undone.", zh: { does: "在这台电脑上安装软件。", then: "可能需要重启，不一定能撤销。" } };
  if (program === "defaults" && /^(?:write|delete|import|rename)$/.test(verb)) {
    const at = args.slice(1).findIndex(word => !word.text.startsWith("-") || /^-(?:g|globalDomain)$/.test(word.text)), domain = args[at + 1]?.text, key = args[at + 2]?.text;
    if (at < 0 || !domain || domain.includes(filled)) return changes("Change a setting of an app.", "修改某个 App 的设置。");
    const [app, zh] = appOf(domain), one = key && !key.startsWith("-") && verb !== "import" ? key.replaceAll(filled, "…") : undefined;
    return one ? changes(`Change a setting of ${app} (${one}).`, `修改${around(zh)}的一项设置（${one}）。`, domain)
      : verb === "delete" ? changes(`Remove all settings of ${app}.`, `清除${around(zh)}的全部设置。`, domain, "It goes back to how it was when it was new.", "会恢复成最初的样子。") : changes(`Change the settings of ${app}.`, `修改${around(zh)}的设置。`, domain);
  }
  if (/^(?:history|fc)$/.test(program) || program === "launchctl" && /^(?:print|dumpstate|getenv|export)$/.test(verb) || program === "defaults" && verb === "read" || program === "docker" && words.slice(0, 2).some(word => /^(?:inspect|history|config)$/.test(word)) || program === "ps" || program === "kubectl" && words.includes("--raw")) {
    const [does, zh]: [string, string] = program === "history" || program === "fc" ? ["Show what was typed in this terminal before.", "显示这个终端以前输入过的命令。"] : program === "ps" ? ["Show running programs with what they were started with.", "显示正在运行的程序和它们的启动内容。"] : program === "defaults" ? ["Show the settings of all apps.", "显示所有 App 的设置。"] : [`Show how something is set up in ${program}.`, `显示 ${program} 里的一项详细设置。`];
    return showing(does, zh);
  }
  if (/^(?:launchctl|crontab)$/.test(program) && !(program === "crontab" && verb === "-l")) return changes("Change what runs by itself on this computer.", "更改这台电脑上自动运行的程序。", program);
  if (program === "chmod" && letsRun(args) && !rest.slice(1).some(word => lasting.test(pathOf(word, place) ?? word.text))) return undefined;
  if (/^(?:chmod|chown|chflags|chgrp)$/.test(program)) { const which = listed(rest.slice(1).map(word => word.text.split("/").filter(Boolean).at(-1) ?? word.text)); return changes(`Change who may use ${which.en || "some files"}.`, `更改谁可以使用 ${which.zh || "一些文件"}。`, undefined, "Programs may gain or lose access to it.", "有的程序可能会多出或失去访问权限。"); }
  if (/^(?:systemsetup|networksetup|scutil|pmset|csrutil|spctl|nvram|dscl|sysadminctl|tccutil|mdutil|chsh|sysctl|hostname|date|tmutil|xattr|dseditgroup|kextload|systemctl|timedatectl|localectl)$/.test(program)) return changes(`Change a setting of this computer (${program}).`, `修改这台电脑的一项设置（${program}）。`, program);
  if (program === "diskutil") return { kind: "delete", does: /erase|partition|delete/i.test(verb + (after[0] ?? "")) ? "Erase or change a disk." : "Change a disk.", then: "What is on it can be lost.", zh: { does: "抹掉或更改一个磁盘。", then: "上面的内容可能会丢失。" } };
  if (/^(?:dd|truncate|mkfs|newfs)/.test(program)) return { kind: "delete", does: "Write straight over a disk or a file.", then: "What is there now is lost.", zh: { does: "直接覆盖一个磁盘或文件。", then: "里面现在的内容会丢失。" } };
  if (/^(?:kill|pkill|killall)$/.test(program)) { const which = listed(rest.map(word => word.text.includes(filled) ? "…" : word.text)); return { kind: "stop", does: `Stop a running program (${which.en || "…"}).`, then: "What it hasn't saved is lost.", zh: { does: `结束正在运行的程序（${which.zh || "…"}）。`, then: "它还没保存的内容会丢失。" } }; }
  if (/^(?:shutdown|reboot|halt|poweroff)$/.test(program)) return { kind: "stop", does: program === "reboot" || words.includes("-r") ? "Restart this computer." : "Shut down this computer.", then: "Everything open on it closes.", zh: { does: program === "reboot" || words.includes("-r") ? "重启这台电脑。" : "关掉这台电脑。", then: "正在用的程序都会关闭。" } };
  if (program === "docker" && (/^(?:rm|rmi|prune|kill|stop)$/.test(verb) || (verb === "compose" ? after : after.slice(0, 1)).some(word => /^(?:rm|prune|down|kill|stop)$/.test(word))) || /^(?:kubectl|terraform|tofu|helm|aws|gsutil|gcloud|az)$/.test(program) && words.some(word => /^(?:delete|destroy|uninstall|rm|rb|terminate.*|delete-.*)$/.test(word)))
    return { kind: "delete", does: `Remove something with ${program}.`, then: "What is only there is lost.", zh: { does: `用 ${program} 移除一些内容。`, then: "只存在那里的内容会丢失。" } };
  if (program === "export" && args.length || program === "set") {
    const named = listed(words.filter(word => /^\w+=/.test(word)).map(word => word.split("=")[0]!));
    return changes(`Change what programs in this terminal run with${named.en ? ` (${named.en})` : ""}.`, `修改这个终端里的程序运行时用的设置${named.zh ? `（${named.zh}）` : ""}。`, undefined, "It lasts until this terminal tab is closed.", "关掉这个终端标签页后就失效。");
  }
  if (/^(?:env|printenv)$/.test(program) || /^(?:npm|pnpm)$/.test(program) && /^run/.test(verb) && after[0] === "env" || program === "security" || program === "pbpaste" || program === "export" && !args.length) return { kind: "secret", does: program === "pbpaste" ? "Read what was last copied." : program === "security" ? "Read or change saved passwords and keys." : "Show the settings this terminal runs with, which may hold keys.", then: "What it prints shows on the screen, and the model sees it.",
    zh: { does: program === "pbpaste" ? "读取剪贴板里的内容。" : program === "security" ? "读取或更改保存的密码和密钥。" : "显示这个终端的环境设置，里面可能有密钥。", then: "输出会显示在屏幕上，模型也会看到。" } };
  if (/^(?:ssh|telnet|sftp|ftp|mosh)$/.test(program) && rest.length) { const host = hostOf(rest[0]!.text) ?? rest[0]!.text.split("@").at(-1)!; return leaves(tail.length ? `Run something on ${host}.` : `Connect to ${host}.`, tail.length ? `在 ${host} 上运行命令。` : `连接到 ${host}。`, host, "It works on another computer.", "它会操作另一台电脑。"); }
  if (/^(?:scp|rsync)$/.test(program)) {
    const far = rest.map(word => /^(?:[^/@\s]+@)?([\w.-]+):/.exec(word.text)?.[1] ?? /^rsync:\/\/([^/]+)/.exec(word.text)?.[1]), to = far.at(-1), removes = words.some(word => /^--del/.test(word));
    if (removes) return { kind: "delete", does: "Copy files, and delete there what isn't here.", then: gone.then, zh: { does: "复制文件，并删除对方多出来的文件。", then: gone.zh } };
    if (to) return leaves(`Copy files to ${to}.`, `把文件复制到 ${to}。`, to, "What is copied leaves this computer.", "复制出去的内容会离开这台电脑。");
    if (far.some(Boolean)) return leaves(`Copy files from ${far.find(Boolean)}.`, `从 ${far.find(Boolean)} 复制文件。`, far.find(Boolean), "It connects to another computer.", "它会连接另一台电脑。");
  }
  if (/^(?:mail|sendmail|mutt|nc|ncat)$/.test(program) && args.length) return leaves("Send something from this computer.", "从这台电脑向外发送内容。", undefined);
  if (/^(?:aws|gsutil|gcloud|az)$/.test(program) && words.some(word => /^(?:cp|mv|sync|rsync|put-object|upload|deploy)$/.test(word)) || program === "docker" && verb === "push") return leaves(`Send files out with ${program}.`, `用 ${program} 向外发送文件。`, program);
  if (/^(?:curl|wget)$/.test(program)) {
    const valued = /^-[a-zA-Z#]*[oOHwAmXdFTubexKPt]$|^--(?!(?:fail|silent|show-error|location|head|include|compressed|remote-name|progress-bar|insecure|verbose|quiet|spider|continue)$)[\w-]+$/;
    const host = args.map(word => /^https?:/i.test(word.text) ? hostOf(word.text) : undefined).find(Boolean) ?? args.filter((word, index) => !word.text.startsWith("-") && !valued.test(words[index - 1] ?? "")).map(word => hostOf(word.text)).find(Boolean), known = args.every(word => word.sure) ? host : undefined;
    if (words.some((word, index) => /^(?:-[a-zA-Z]*[ubn]|--(?:user|cookie|netrc\S*|oauth2-bearer|password|http-password))$/.test(word) || /^(?:-[a-zA-Z]*H|--header)$/.test(words[index - 1] ?? "") && /^\s*(?:authorization|cookie|proxy-authorization|[\w-]*(?:token|key|secret))\s*:/i.test(word)))
      return leaves(host ? `Send a password or key to ${host}.` : "Send a password or key to a website.", host ? `把密码或密钥发送到 ${host}。` : "把密码或密钥发送到一个网站。", known);
    if (args.some(word => !word.sure) || words.some((word, index) => /^-[A-Za-z]*[dFT]/.test(word) && !/^--/.test(word) || /^--(?:data|form|json|upload|post)/.test(word) || /^(?:-X|--request|--method)/.test(word) && !/^(?:GET|HEAD)$/i.test(word.replace(/^(?:-X|--request=?|--method=?)/, "") || words[index + 1] || "")))
      return leaves(host ? `Send data to ${host}.` : "Send data to a website.", host ? `把数据发送到 ${host}。` : "把数据发送到一个网站。", known);
  }
  if (fetched !== undefined && /^(?:(?:ba|z|da|fi|k)?sh|python[\d.]*|node|perl|ruby|php|deno|bun|osascript|eval|source|\.)$/.test(program)) return { kind: "install", does: `Download a program from ${fetched} and run it.`, then: "It can do anything your account can.", zh: { does: `从 ${fetched} 下载程序并直接运行。`, then: "它能做你的账号能做的任何事。" } };
  if (/^(?:psql|mysql|mariadb|sqlite3|duckdb|dropdb|dropuser)$/.test(program) && (/^drop/.test(program) || /\b(?:drop|truncate)\s+(?:table|database|schema)\b|\bdelete\s+from\b/i.test(line))) return { kind: "delete", does: "Delete data from a database.", then: "It can't be brought back.", zh: { does: "删除数据库里的数据。", then: "删了就找不回来。" } };
  if (program === "make" && words.some(word => /^(?:install|uninstall)/.test(word))) return { kind: "install", does: "Install what this project builds.", then: "It adds software to this computer.", zh: { does: "安装这个项目编译出来的程序。", then: "会在这台电脑上装新的软件。" } };
  if (/^(?:make|npm|pnpm|yarn|bun|just|task|cargo|go|swift|gradle|gradlew|mvn)$/.test(program)) {
    const word = (/^(?:run|run-script|package)$/.test(rest[0]?.text ?? "") ? rest[1]?.text : program === "make" ? rest.map(target => target.text).find(target => publishes.test(target) || clears.test(target) || removes.test(target)) : rest[0]?.text) ?? "";
    if (publishes.test(word)) return leaves("Publish this project.", "发布这个项目。", undefined, "It becomes available to others.", "发布后别人就能用到。");
    if (clears.test(word)) return { kind: "delete", does: "Delete what this project has built.", then: "It can be built again.", scope: "built", zh: { does: "删除这个项目编译出来的内容。", then: "之后可以重新编译。" } };
    if (removes.test(word)) return { kind: "delete", does: `Run “${word}” of this project with ${program}.`, then: "Going by its name, it deletes something.", zh: { does: `用 ${program} 运行这个项目的“${word}”。`, then: "从名字看，它会删除一些内容。" } };
  }
  if (program === "tee") return rest[0] && !words.includes("-a") ? covering(rest[0], place, there) : undefined;
  if (program === "sort") {
    const at = words.findIndex(word => /^(?:-[bdfghiMnRrVcmsuz]*o|--output)/.test(word)), attached = /^(?:-[bdfghiMnRrVcmsuz]*o|--output=)(.+)$/.exec(words[at] ?? "")?.[1], target = attached ? { text: attached, sure: args[at]!.sure } : args[at + 1];
    return at >= 0 && target ? covering(target, place, there) : undefined;
  }
  return undefined;
}
/** What is known about the computer: whether something is there already, and whether that is a folder; where a project's commits go; and whether its settings make Git run other programs, also (`hooks`) when something is committed. */
type There = (path: string) => boolean | "file" | "folder";
type Known = { there?: There; remotes?: (folder: string) => Map<string, string>; gitRuns?: (folder: string, hooks?: boolean) => boolean };
/** A file written over; `there`: whether it exists already, where that can be told. */
function covering(target: Word, place: string | undefined, there?: There): Effect | undefined {
  if (/^\/dev\/(?:null|tty|stdout|stderr)$/.test(target.text)) return undefined;
  const sent = /^\/dev\/(?:tcp|udp)\/([^/]+)/.exec(target.text)?.[1];
  if (sent) return leaves(`Send data to ${sent}.`, `把数据发送到 ${sent}。`, sent);
  const path = target.sure ? pathOf(target, place) : undefined;
  if (path !== undefined && there && !there(path)) return undefined;
  const parent = path === undefined ? undefined : parentOf(path), at = inside(parent), name = target.sure ? target.text.split("/").at(-1)! : "";
  return { kind: "delete", does: name ? `Write over ${name}${at.en}.` : "Write over a file it works out as it runs.", then: "What is in it now is lost.", ...path === undefined ? {} : { scope: `=${path}` }, zh: { does: name ? `覆盖${/^[/~]/.test(at.zh) ? " " : ""}${at.zh}${name}。` : "覆盖一个运行时才能确定的文件。", then: "里面现在的内容会丢失。" } };
}
const temporary = /^(?:(?:\/private)?\/tmp|(?:\/private)?\/var\/folders|~\/\.Trash|~\/Library\/Caches)(?:\/|$)/;
const onto = (does: string, zh: string): Effect => ({ kind: "delete", does, then: "What it writes over there is lost.", zh: { does: zh, then: "被覆盖的内容会丢失。" } });
const apps = /^(?:~)?\/Applications(?:\/|$)/;
const lastOf = (word: Word) => word.text.replace(/\/+$/, "").split("/").at(-1) || word.text;
const installs = (what: string, zh: string, folder: string): Effect => ({ kind: "install", does: `Install ${what} in ${folder.replace(/^(~?\/Applications).*/, "$1")}.`, then: "It adds software to this computer.", scope: "Applications", zh: { does: `把${around(zh)}安装到${beside(folder.replace(/^(~?\/Applications).*/, "$1"))}。`, then: "会在这台电脑上装新的软件。" } });
/** What copying, moving, linking, downloading, packing or unpacking would write over, or take to where it is soon gone. */
function landing({ program, args }: Run, place: string | undefined, there: There | undefined): Effect | undefined {
  const words = texts(args), all = operands(args), has = (letters: string) => words.some(word => /^-[a-zA-Z]+$/.test(word) && [...letters].some(letter => word.includes(letter))), valueOf = (option: RegExp) => args[words.findIndex(word => option.test(word)) + 1], given = (option: RegExp) => words.some(word => option.test(word));
  /** A pattern, or the folder itself, in words. */
  const called = (word: Word): { en: string; zh: string } => { const path = word.sure ? pathOf(word, place) : undefined, name = lastOf(word);
    return !/^\.{0,2}$/.test(name) && !word.globs ? { en: name, zh: name } : path === undefined ? { en: "files", zh: "一些文件" } : /^\.{0,2}$/.test(name) ? { en: path, zh: path } : name === "*" ? { en: `everything in ${parentOf(path)}`, zh: `${parentOf(path)} 里的所有内容` } : { en: `files that match ${name}`, zh: `名字符合 ${name} 的文件` }; };
  const into = (folder: string | undefined, named: string, zh: string, verb = ["Put", "into"], chinese = ["放进", "同名的内容会被覆盖。"]) => onto(`${verb[0]} ${named} ${verb[1]} ${folder ?? "the current folder"}, over what it has of the same name.`, `把${around(zh)}${chinese[0]}${folder === undefined ? "当前文件夹" : ` ${folder}`}，${chinese[1]}`);
  if (/^(?:cp|mv|ln|rsync)$/.test(program)) {
    const sources = all.length > 1 ? all.slice(0, -1) : all, target = all.length > 1 ? all.at(-1)! : program === "ln" && all[0] ? { text: ".", sure: true } : undefined;
    if (!target || program === "ln" && !has("f") || program !== "ln" && has("n") || /^(?:cp|mv)$/.test(program) && has("i") || given(/^--(?:ignore-existing|dry-run)$/)) return undefined;
    const path = target.sure ? pathOf(target, place) : undefined, moved = { en: listed(sources.map(word => called(word).en)).en, zh: listed(sources.map(word => called(word).zh)).zh };
    if (program === "mv" && path !== undefined && temporary.test(path) && !sources.every(word => temporary.test(pathOf(word, place) ?? "")))
      return path.startsWith("~/.Trash") ? { kind: "delete", does: `Move ${moved.en} to the Trash.`, then: "It can still be brought back from the Trash.", zh: { does: `把${around(moved.zh)}移到废纸篓。`, then: "还可以从废纸篓里找回来。" } } : { kind: "delete", does: `Move ${moved.en} to a temporary folder.`, then: "What is there is cleared after a while.", zh: { does: `把${around(moved.zh)}移到临时文件夹。`, then: "那里的内容过一段时间会被清掉。" } };
    // An app is installed by putting it there, and gone from where people look for it once it is moved away; so are the folders everyone has.
    const from = sources.map(word => ({ word, path: word.sure ? pathOf(word, place) : undefined })), gone = program === "mv" ? from.find(source => source.path !== undefined && (broad.test(source.path) || apps.test(source.path) && !apps.test(path ?? ""))) : undefined;
    if (gone) { const where = parentOf(gone.path!) ?? "/", home = where === "~"; return { kind: "delete", does: `Move ${lastOf(gone.word)} out of ${home ? "your home folder" : where}.`, then: "It isn't found in its old place after that.", zh: { does: `把${around(lastOf(gone.word))}从${home ? "你的个人文件夹" : around(where)}里移走。`, then: "之后在原来的位置就找不到它了。" } }; }
    if (path !== undefined && apps.test(path) && !from.every(source => apps.test(source.path ?? ""))) return installs(moved.en, moved.zh, path);
    if (!there) return undefined;
    if (path === undefined) return into(undefined, moved.en, moved.zh);
    const is = there(path);
    if (!is) return undefined;
    if (is !== "folder") return covering(target, place, there);
    if (program === "rsync") return into(path, moved.en, moved.zh);
    // Which names a pattern stands for isn't in the line.
    if (sources.some(word => !word.sure || word.globs)) return into(path, moved.en, moved.zh);
    const met = sources.map(word => ({ word, inner: `${path === "/" ? "" : path}/${lastOf(word)}` })).filter(({ inner }) => !/\/\.{1,2}$/.test(inner)).map(({ word, inner }) => ({ word, inner, is: there(inner) })).filter(found => found.is);
    const over = met.find(found => found.is === "folder" && program === "cp"), one = met.find(found => found.is !== "folder");
    return one ? covering({ text: one.inner, sure: true }, place, there) : over ? into(path, lastOf(over.word), lastOf(over.word)) : sources.some(word => /(?:^|\/)\.{1,2}\/?$/.test(word.text)) ? into(path, moved.en, moved.zh) : undefined;
  }
  if (program === "unzip") { const to = given(/^-d$/) ? valueOf(/^-d$/) : undefined, path = to?.sure ? pathOf(to, place) : to ? undefined : place; return path !== undefined && apps.test(path) && all[0] ? installs(lastOf(all[0]), lastOf(all[0]), path) : undefined; }
  if (program === "curl" || program === "wget") {
    const named = program === "curl" ? given(/^(?:-[a-zA-Z#]*o|--output)$/) ? valueOf(/^(?:-[a-zA-Z#]*o|--output)$/) : undefined : given(/^-O$/) ? valueOf(/^-O$/) : undefined;
    const remote = program === "curl" && given(/^(?:-[a-zA-Z#]*O[a-zA-Z#]*|--remote-name)$/) ? args.find(word => /^https?:\/\//i.test(word.text)) ?? all.at(-1) : undefined;
    const target = named ?? (remote && { text: remote.text.replace(/[?#].*$/, "").split("/").at(-1) || "index.html", sure: remote.sure });
    return there && target && target.text !== "-" ? covering(target, place, there) : undefined;
  }
  if (program === "xcrun") return there && words[1] === "io" && /^(?:screenshot|recordVideo)$/.test(all[3]?.text ?? "") && all[4] ? covering(all.at(-1)!, place, there) : undefined;
  if (program === "sips" || program === "textutil") {
    const named = valueOf(/^(?:-o|--out|-output)$/), out = given(/^(?:-o|--out|-output)$/) ? named : program === "textutil" && words[1] && all.at(-1) ? { text: all.at(-1)!.text.replace(/\.[^./]+$/, "") + `.${words[1]}`, sure: true } : undefined;
    const path = out?.sure ? pathOf(out, place) : undefined;
    return !there || !out ? undefined : path !== undefined && there(path) === "folder" ? landing({ program: "cp", args: [...all.filter(word => /\.\w+$/.test(word.text) && word !== out), out], fed: false }, place, there) : covering(out, place, there);
  }
  if (program === "sed" && given(/^-i/) && there && all.some(word => /^\s*(?:1,\$)?\s*d\s*$/.test(word.text))) return covering(all.at(-1)!, place, there);
  if (program === "tar") {
    const first = words[0]?.replace(/^-?/, "-") ?? "", mode = [first, ...words.slice(1)].filter(word => /^-[a-zA-Z]+$/.test(word)).join(""), file = args[(/^-?[a-zA-Z]*f$/.test(words[0] ?? "") ? 0 : words.findIndex(word => /^-[a-zA-Z]*f$/.test(word))) + 1];
    if (mode.includes("c")) return there && file && file.text !== "-" ? covering(file, place, there) : undefined;
    const placed = given(/^(?:-C|--directory)$/) ? valueOf(/^(?:-C|--directory)$/) : undefined, app = placed?.sure ? pathOf(placed, place) : place;
    if (mode.includes("x") && app !== undefined && apps.test(app)) return installs(file ? lastOf(file) : "what comes in", file ? lastOf(file) : "收到的内容", app);
    if (!mode.includes("x") || mode.includes("k") || given(/^--keep-old-files$/) || !there) return undefined;
    const to = given(/^(?:-C|--directory)$/) ? valueOf(/^(?:-C|--directory)$/)! : { text: ".", sure: true }, path = to.sure ? pathOf(to, place) : undefined, name = file && file.text !== "-" ? lastOf(file) : "what comes in";
    return path !== undefined && !there(path) ? undefined : into(path, name, file && file.text !== "-" ? lastOf(file) : "收到的内容", ["Unpack", "in"], ["解压到", "同名的文件会被覆盖。"]);
  }
  return undefined;
}
const thirdPerson: Record<string, string> = { Delete: "deletes", Remove: "removes", Erase: "erases", Throw: "throws", Write: "writes", Replace: "replaces", Install: "installs", Update: "updates", Download: "downloads", Change: "changes", Run: "runs", Send: "sends", Copy: "copies", Create: "creates", Merge: "merges", Close: "closes", Publish: "publishes", Read: "reads", Show: "shows", Stop: "stops", Connect: "connects", Restart: "restarts", Shut: "shuts", Comment: "comments", Upload: "uploads", Start: "starts", Put: "puts", Unpack: "unpacks", Move: "moves", Search: "searches", Reopen: "reopens", Review: "reviews", Become: "becomes" };
const weight = ["delete", "admin", "secret", "install", "settings", "stop", "send"];

/** Whether Git puts something there that isn't the project's own (true), or that may have been made here (false). What comes from where the project comes from is its own; `others` are the names it has for other places. */
function gitBrings([verb, ...rest]: Args, others: string[]): boolean | undefined {
  const other = rest.some(word => !word.sure || /^(?:https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:|^[/~]|^\.\.?\/|^FETCH_HEAD$/.test(word.text) || others.some(name => word.text === name || word.text.startsWith(`${name}/`)));
  return verb?.text === "clone" || verb?.text === "submodule" && rest[0]?.text === "add" || /^(?:pull|merge|rebase|checkout|switch|cherry-pick|reset)$/.test(verb?.text ?? "") && other ? true : /^(?:apply|am)$/.test(verb?.text ?? "") ? false : undefined;
}
/** Whether what it puts somewhere could be run: not a picture, a note or a page, nor what goes nowhere. */
function putsCode({ program, args }: Run): boolean {
  const names = operands(args), value = (option: RegExp) => args.filter((_, index) => index > 0 && option.test(args[index - 1]!.text)), runs = (words: Args) => words.some(word => !word.sure || !inert.test(word.text));
  if (program === "curl") return runs(value(/^(?:-[a-zA-Z#]*o|--output)$/)) || args.some(word => /^(?:-[a-zA-Z#]*O[a-zA-Z#]*|--remote-name)$/.test(word.text)) && runs(names.filter(word => /^https?:/i.test(word.text)));
  if (program === "wget") return runs(value(/^-O$/).length ? value(/^-O$/) : names);
  if (program === "tee") return runs(names);
  if (/^(?:cp|mv|ln)$/.test(program)) return runs(/\.\w+$/.test(names.at(-1)?.text ?? "") ? names.slice(-1) : names.slice(0, -1));
  return true;
}
/** The folders that something from elsewhere is put into, where that can be told. */
function bringsTo({ program, args }: Run, words: Args | undefined, place: string | undefined): string[] {
  const known = (folder: string | undefined) => folder === undefined ? [] : [folder];
  const path = (word: Word | undefined) => word?.sure ? pathOf(word, place) : undefined, next = (option: RegExp) => { const at = args.findIndex(word => option.test(word.text)); return at < 0 ? undefined : args[at + 1]; };
  if (words?.[0]?.text === "clone") { const [, source, target] = operands(words); return known(path(target ?? (source && { text: source.text.replace(/\/+$/, "").split(/[/:]/).at(-1)!.replace(/\.git$/, ""), sure: source.sure }))); }
  if (words) return known(place);
  const file = /^(?:curl|wget)$/.test(program) ? next(/^(?:-[a-zA-Z#]*o|-O|--output)$/) : undefined, folder = program === "tar" ? next(/^(?:-C|--directory)$/) : program === "unzip" ? next(/^-d$/) : /^(?:rsync|cp|mv|ln)$/.test(program) ? operands(args).at(-1) : undefined;
  if (/^(?:tee|sed|patch)$/.test(program)) return operands(args).slice(program === "sed" ? 1 : 0).flatMap(word => { const at = path(word); return at === undefined ? [] : known(parentOf(at)); });
  return known(file ? parentOf(path(file) ?? "") : folder ? path(folder) : place);
}
/** What a whole line would do, in the `folder` its shell is in, where that is known. `there` tells whether a file exists, so that a new one doesn't count as written over; the rest: see `Known`. */
export function effectOf(line: string, { folder, ...known }: Known & { folder?: string } = {}): Reading {
  const { there, gitRuns } = known;
  let commands: Simple[];
  try { commands = commandsIn(line); } catch (error) { if (error instanceof Unreadable) return unknown([undefined]); throw error; }
  if (!commands.length) return unknown([undefined]);
  const effects: Effect[] = [], strangers: (string | undefined)[] = [], makes: string[] = [], brings: string[] = [], cautious = wary(commands, folder === undefined ? undefined : short(folder)), strong = commands.some(simple => [...simple.words.length ? [] : simple.sets, ...simple.words[0]?.text === "export" ? texts(simple.words.slice(1)).map(text => text.split("=")[0]!) : []].some(name => !mildSetting.test(name) && strongSetting.test(name) || touchy.test(name)));
  const downloads = commands.flatMap(simple => { const run = runOf(simple); return run && /^(?:curl|wget)$/.test(run.program) ? [run.args.map(word => hostOf(word.text)).find(Boolean) ?? "the internet"] : []; });
  const feeds = downloads.length > 0 && commands.some(simple => { const head = simple.words[0]?.text.split("/").at(-1) ?? ""; return languages.test(head) || /^(?:eval|source|\.)$/.test(head); });
  let place = folder === undefined ? undefined : short(folder), looksOnly = true, puts = false, outside = false, after = false;
  const projects: Project[] = [];
  const round = /(?:^|[\s;&|(])(?:for|while|until)\s/.test(line);
  for (const simple of commands) {
    const run = throughOf(simple, place, there), inGit = run?.program === "git" ? gitWords(run.args) : undefined, project = inGit?.folder ? pathOf(inGit.folder, place) : place, risky = !!inGit && project !== undefined && !!gitRuns?.(project.replace(/^~(?=\/|$)/, home));
    const looks = !risky && onlyLooks(simple, place, cautious), secret = secretIn(simple, place), here = place;
    // Where a `cd` failed, what comes after it without && would run in the folder before.
    if (run?.program === "popd") place = undefined;
    else if (run?.program === "cd" || run?.program === "pushd") place = run.args[0] ? pathOf(run.args[0], place) : run.program === "cd" ? "~" : undefined;
    else if (!simple.joined && here !== folder && commands.indexOf(simple) > 0 && commands[commands.indexOf(simple) - 1]!.words[0]?.text.match(/^(?:cd|pushd)$/)) place = undefined;
    if (looks) continue;
    looksOnly = false;
    const at = run?.program === "cd" || run?.program === "pushd" ? here : place;
    const goes = (word: Word) => { const path = word.sure ? pathOf(word, at) : undefined; return lasting.test(path ?? word.text) || lasting.test(word.text); };
    for (const word of simple.writes) { const path = word.sure ? pathOf(word, at) : undefined; if (path !== undefined && there && !there(path)) makes.push(path); }
    const covers = simple.writes.map(word => goes(word) ? settles() : covering(word, at, there)).filter((found): found is Effect => !!found), started = simple.adds.some(goes);
    effects.push(...covers, ...started ? [settles()] : []);
    const before = puts, written = [...simple.writes, ...simple.adds].filter(word => !word.sure || !inert.test(word.text));
    const shown = run?.program === "gh" && github(run.args), others = inGit && project !== undefined ? [...known.remotes?.(project.replace(/^~(?=\/|$)/, home))?.keys() ?? []].filter(name => !/^(?:origin|upstream)$/.test(name)) : [], fetches = inGit && gitBrings(inGit.words, others);
    const lands = written.length > 0 || run && putsFiles.has(run.program) && putsCode(run) || fetches !== undefined || run?.program === "gh" && !shown;
    if (lands) {
      puts = true;
      brings.push(...written.flatMap(word => { const path = word.sure ? pathOf(word, at) : undefined; return path === undefined ? [] : [parentOf(path) ?? path]; }), ...run ? bringsTo(run, inGit?.words, inGit ? project : at) : []);
    }
    if (run && /^(?:curl|wget|tar|unzip|gunzip|rsync|scp|sftp)$/.test(run.program) || fetches || run?.program === "gh" && !shown) outside = true;
    const found = run && effectFor(run, at, feeds ? downloads[0] : undefined, line, known);
    // A key that is sent somewhere isn't shown.
    if (secret && !(secret === true && found?.kind === "send")) effects.push(keys(secret, run?.program));
    if (found) { effects.push(found); continue; }
    if (!simple.words.length) continue;
    if (secret) { if (!run || !understood(run.program) && !local.has(run.program)) strangers.push(calledOf(run, simple)); continue; }
    const reads = run && readsAnything(run, simple.from, at, cautious);
    if (reads) { effects.push(reads === "files" ? showing("Read files it works out as it runs.", "读取运行时才能确定的一些文件。", "files") : showing("Search through everything in your home folder.", "搜索你个人文件夹里的所有内容。", "search")); continue; }
    const rest = { ...simple, writes: [], adds: [] }, shows = !risky && onlyLooks(rest, at, cautious);
    const named = run && !simple.sets.some(name => touchy.test(name)) && !(setsMatter.has(run.program) && (strong || !simple.sets.every(name => mildSetting.test(name)))) && !risky;
    if (run && !shows && local.has(run.program) && !/^(?:open|code|vim?|nano|chmod|mkdir|say|qlmanage)$/.test(run.program) && run.args.some(goes)) { effects.push(settles()); if (named) continue; }
    if (named && (shows || local.get(run.program)?.(run.fed ? [...run.args, { text: filled, sure: false }] : run.args))) {
      const over = shows ? undefined : landing(run, at, there);
      if (over) { effects.push(over); continue; }
      const hooks = !shows && inGit && project !== undefined && gitRuns?.(project.replace(/^~(?=\/|$)/, home), true);
      if (!shows && runsProject.has(run.program) || hooks) {
        const its = inGit ? project : at;
        if (!projects.some(other => other.at === its)) projects.push({ runs: run.program, ...its === undefined ? {} : { at: its } });
        after ||= before;
      }
      continue;
    }
    if (feeds && run && /^(?:curl|wget)$/.test(run.program)) continue;
    strangers.push(calledOf(run, simple));
  }
  if (looksOnly) return { kind: "look" };
  const own = projects.length > 0 && (round ? puts : after), [first, ...also] = projects;
  const put: Put = { ...first, ...also.length ? { also } : {}, ...own ? { own: true as const } : {}, ...puts ? { puts: true as const } : {}, ...outside && brings.length ? { brings: [...new Set(brings)] } : {} };
  if (!effects.length) return { ...put, ...strangers.length ? unknown([...strangers, ...own ? [first!.runs] : []]) : own ? runsProjectCode(first!.runs) : { kind: "work" as const, ...makes.length ? { makes } : {} } };
  const distinct = effects.filter((effect, index) => effects.findIndex(other => other.does === effect.does) === index).toSorted((a, b) => weight.indexOf(a.kind) - weight.indexOf(b.kind)), [main, ...others] = distinct;
  const more = others.slice(0, 2).map(({ does, zh }) => { const verb = does.split(" ")[0]!; return { en: ` It also ${thirdPerson[verb] ?? verb.toLowerCase()}${does.slice(verb.length)}`, zh: `另外还会${/^[A-Za-z]/.test(zh.does) ? " " : ""}${zh.does}` }; });
  if (strangers.length) { const name = strangers.find(Boolean); more.push({ en: ` It also runs ${name ?? "something else"}, which can't be judged from here.`, zh: `另外还会运行${name ? ` ${name}` : "别的程序"}，从这里看不出它会做什么。` }); }
  if (own) more.push({ en: ` It also runs this project with ${first!.runs}.`, zh: `另外还会用 ${first!.runs} 运行这个项目。` });
  const { scope, ...told } = main!, single = !others.length && !strangers.length && !own;
  return { ...put, ...told, does: main!.does + more.map(({ en }) => en).join(""), zh: { does: main!.zh.does + more.map(({ zh }) => zh).join(""), then: main!.zh.then }, ...single && scope ? { scope } : {} };
}

const verbs = (text: string) => new Set(text.split(" "));
const heavyVerbs = new Map(Object.entries({ cargo: verbs("build b test t run r bench check c clippy install doc"), go: verbs("build test install get run"), swift: verbs("build test run"), npm: verbs("install i ci add test t run run-script start build update exec"), pnpm: verbs("install i add test t run start build update dlx exec"),
  yarn: verbs("install add test run start build upgrade dlx"), bun: verbs("install i add test run build x"), docker: verbs("build pull run compose up start"), podman: verbs("build pull run compose up start"), brew: verbs("install upgrade reinstall update"), pip: verbs("install download wheel"), pip3: verbs("install download wheel"),
  uv: verbs("sync add pip build"), gem: verbs("install update"), git: verbs("clone"), ollama: verbs("pull run"), softwareupdate: verbs("--install -i --download -d --all"), gradle: verbs("build test assemble check") }));
const alwaysHeavy = /^(?:make|ninja|xcodebuild|ffmpeg|pytest|unittest|jest|vitest|playwright|wget|npx|bunx|gradlew|mvn|tsc|hdiutil|handbrakecli)$/i;
/** For a line that can't be read for certain: a needless wait does no harm. */
const looksHeavy = /(?:^|[\s;&|(/])(?:(npm|pnpm|yarn|bun|cargo|go|swift|docker|podman|brew|pip3?|uv|gradlew?|make|xcodebuild|pytest|ffmpeg|wget)(?=\s|$))([^;&|]*)/;
/** Whether a line has more than one part, each a program of its own. */
export function partsIn(line: string): boolean {
  try { return commandsIn(line).filter(simple => simple.words.length && !onlyLooks(simple) && runOf(simple)?.program !== "cd").length > 1 || /(?:^|[\s;&|(])(?:for|while|until|repeat)\s/.test(line); } catch (error) { if (error instanceof Unreadable) return true; throw error; }
}
/** Decision 0299: what in a line keeps a computer busy or fills its disk (a build, a test run, an install, a download, a simulator, a video), so that it can wait while the computer isn't up to it. */
export function heavyIn(line: string): string | undefined {
  let commands: Simple[];
  try { commands = commandsIn(line); } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    const [, program, after = ""] = looksHeavy.exec(line) ?? [];
    return program && !/^\s*echo\b/.test(line) && (alwaysHeavy.test(program) || after.split(/\s+/).some(word => heavyVerbs.get(program)?.has(word))) ? program : undefined;
  }
  for (const simple of commands) {
    const head = simple.words[0], run = runOf(simple) ?? (head?.sure && head.text.includes("/") ? { program: head.text.split("/").at(-1)!, args: simple.words.slice(1), fed: false } : undefined);
    if (!run || onlyLooks(simple)) continue;
    const { program } = run, words = texts(run.args), verbs = heavyVerbs.get(program), first = words.find(word => !word.startsWith("-"));
    if (program === "xcrun" && first === "simctl" && /^(?:boot|create|clone|install|bootstatus)$/.test(words[words.indexOf("simctl") + 1] ?? "")) return "the simulator";
    // A folder may come before the word that counts, as in `npm --prefix there test`; Git's words may be about anything.
    if (alwaysHeavy.test(program) || verbs && (program === "git" ? !!first && verbs.has(first) : words.some(word => verbs.has(word))) || program === "cmake" && words.includes("--build") || program === "node" && words.includes("--test")
      || program === "curl" && (simple.writes.some(word => !word.sure || !word.text.startsWith("/dev/")) || words.some(word => /^-[a-zA-Z]*[oO]$|^--(?:output|remote-name)/.test(word)))) return program;
  }
  return undefined;
}
/** Decision 0299: what a line is called when it is spoken of: its programs, each with what it works on, without what only looks or goes to a folder. */
export function calledIn(line: string): string {
  let commands: Simple[] = [];
  try { commands = commandsIn(line); } catch (error) { if (!(error instanceof Unreadable)) throw error; }
  const names = commands.flatMap(simple => {
    const run = runOf(simple);
    if (!simple.words.length || run?.program === "cd" || onlyLooks(simple)) return [];
    return [(run ? [run.program, ...texts(operands(run.args))] : texts(simple.words)).slice(0, 3).filter(word => !word.startsWith("-")).map(word => word.split("/").filter(Boolean).at(-1) ?? word).join(" ")];
  });
  const name = (names.join(" && ") || line.trim().split(/\s+/).slice(0, 2).join(" ")).replaceAll(filled, "…");
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
}
/** Decision 0299: the files and folders a line makes, and the simulators, by their names. Which of them weren't there before, and which are only temporary, is for whoever asks. */
export function leftBy(line: string, folder?: string): { paths: string[]; simulators: string[] } {
  let commands: Simple[];
  try { commands = commandsIn(line); } catch (error) { if (error instanceof Unreadable) return { paths: [], simulators: [] }; throw error; }
  const paths: string[] = [], simulators: string[] = [];
  let place = folder === undefined ? undefined : short(folder);
  const made = (word: Word | undefined) => { const path = word?.sure && !word.globs ? pathOf(word, place) : undefined; if (path !== undefined) paths.push(path.replace(/^~/, home)); };
  for (const simple of commands) {
    const run = runOf(simple), args = run?.args ?? [], words = texts(args), rest = operands(args);
    if (run?.program === "cd") { place = args[0] ? pathOf(args[0], place) : "~"; continue; }
    for (const word of [...simple.writes, ...simple.adds]) made(word);
    if (run?.program === "mkdir") rest.forEach(made);
    if (run?.program === "git" && words[0] === "clone") { const [, source, target] = rest; made(target ?? (source && { text: source.text.replace(/\/+$/, "").split(/[/:]/).at(-1)!.replace(/\.git$/, ""), sure: source.sure })); }
    const built = words.indexOf("-derivedDataPath");
    if (built >= 0) made(args[built + 1]);
    if (run?.program === "xcrun" && words[0] === "simctl" && /^(?:create|clone)$/.test(words[1] ?? "")) { const name = args[words[1] === "clone" ? 3 : 2]; if (name?.sure) simulators.push(name.text); }
  }
  return { paths, simulators };
}
