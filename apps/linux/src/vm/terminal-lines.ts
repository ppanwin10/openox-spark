/** Decision 0297: what a line typed in a terminal would do, read the way a shell reads it. It errs on the side of asking, but words in plain language, such as a message to a program that
 * runs there, aren't commands: a rule looks only where a command stands. */
type Command = { program: string; words: string[]; text: string };
/** These run what comes after them. Of their options, the letters name those whose value is a word of its own. */
const before = new Map(Object.entries({ env: "uCP", time: "of", nohup: "", command: "", exec: "a", builtin: "", caffeinate: "tw", nice: "n", timeout: "sk", gtimeout: "sk", stdbuf: "ioe", setsid: "", arch: "", xargs: "nPILsEJRSda",
  if: "", elif: "", while: "", until: "", then: "", do: "", else: "", "!": "", noglob: "", nocorrect: "", "-": "", npx: "p", bunx: "p", pnpx: "p", uvx: "p", sh: "oO", bash: "oO", zsh: "oO", dash: "oO", fish: "", ksh: "oO", csh: "", tcsh: "" }));
const shells = /^(?:(?:ba|z|da|fi|k|c|tc)?sh)$/;
/** With these first words they do too. */
const runs = new Map(Object.entries({ npm: ["exec", "x"], pnpm: ["exec", "dlx"], yarn: ["exec", "dlx"], bun: ["x"], pipx: ["run"], uv: ["run"], poetry: ["run"], bundle: ["exec"], mise: ["exec", "x"] }));
/** Programs whose names also begin a sentence: "Kill the server when you're done", "open the .env file and check the port". A disk that ignores case runs "Rm x" as well, so no other name does. */
const spoken = new Set(["kill", "open", "make", "find", "source", "code", "node", "mail", "less", "more", "head", "tail", "just", "task"]);
const goesOn = /^(?:the|an?|this|that|these|those|my|your|our|its?|all|any|every|each|me|us|them|up|out|down|sure|for|to|with|and|if|when|how|what|why|whether|so)$/i;
const capital = (word: string) => /^[A-Z][a-z]+$/.test(word);
const spokenHere = (name: string, next = "") => spoken.has(name.toLowerCase()) && (goesOn.test(next) || capital(name) && !/^[-%$~\d]|[./*]/.test(next));

function commandsOf(line: string): Command[] {
  return line.split(/\r\n|[\r\n;|&(){}`]+/).flatMap(part => {
    // Quotes and backslashes inside a word don't change what runs. A program such as another agent runs a line that begins with "!" as a command.
    const words = part.replace(/^\s*!+(?=[^\s=])/, "").replace(/[\\'"]/g, "").trim().split(/\s+/).filter(Boolean);
    const found: Command[] = [], add = (at: number, program: string) => { found.push({ program, words: words.slice(at + 1), text: words.slice(at).join(" ") }); };
    let first = 0;
    for (;;) {
      while (/^[A-Za-z_]\w*=/.test(words[first] ?? "")) first++;
      const name = (words[first]?.split("/").at(-1) ?? "").toLowerCase(), values = before.get(name) ?? (runs.get(name)?.includes(words[first + 1] ?? "") ? "" : undefined);
      // A shell runs what comes after -c; what comes first otherwise is a file.
      if (values === undefined || shells.test(name) && !words.slice(first + 1).some(word => /^-[a-z]*c$/i.test(word)) || spokenHere(words[first]!, words[first + 1])) break;
      if (shells.test(name)) add(first, name);
      first += before.has(name) ? 1 : 2;
      for (let word; (word = words[first]) !== undefined && (word.startsWith("-") || /^\d+(?:\.\d+)?[smhd]?$/.test(word)); first++) if (/^-[A-Za-z]$/.test(word) && values.includes(word[1]!)) first++;
    }
    const name = words[first]?.split("/").at(-1) ?? "";
    if (name) add(first, spokenHere(name, words[first + 1]) ? "" : name.toLowerCase());
    return found;
  });
}

const alwaysRisky = new Set(["sudo", "doas", "su", "rm", "rmdir", "unlink", "shred", "srm", "trash", "dd", "diskutil", "truncate", "passwd", "killall", "pkill", "shutdown", "reboot", "halt", "osascript", "launchctl", "crontab", "eval",
  "chmod", "chown", "rimraf", "trash-put", "del-cli", "dropdb", "dropuser"]);
const managers = new Set(["kubectl", "terraform", "tofu", "helm", "aws", "gsutil", "gcloud", "az", "gh", "brew", "npm", "pnpm", "yarn", "bun", "pip", "pip3", "uv", "cargo", "gem", "docker", "docker-compose", "podman"]);
const removing = new Set(["delete", "destroy", "uninstall", "remove", "rm", "rmi", "rb", "prune", "purge", "unpublish", "apply"]);
const removes = /^(?:delete|destroy|remove|terminate|deregister|purge)-/;
const languages = /^(?:python[\d.]*|node|perl|ruby|php|lua|bun|deno)$/;
/** No file is named, so it runs what comes in from a pipe, a here-document or whoever types into it next. */
const openEnded = (program: string, words: string[]) => (shells.test(program) || languages.test(program)) && !words.some(word => /^(?:-[vVh]|--?version|--help)$/.test(word))
  && (words.includes("-s") || !words.slice(0, words.findIndex(word => word.startsWith("<")) >>> 0).some(word => !word.startsWith("-")));
/** What a language runs from the line itself, which only it can read. */
const inline = (program: string, words: string[]) => languages.test(program) && (words[0] === "eval"
  || words.slice(0, words.findIndex(word => !word.startsWith("-")) >>> 0).some(word => /^(?:-[a-zA-Z]*[ceEr]|-p|--eval|--print)$/.test(word)));
const downloads = new Set(["curl", "wget"]), runners = /^(?:(?:ba|z|da|fi|k|c|tc)?sh|python[\d.]*|node|perl|ruby|php|deno|bun|source|\.|open|installer)$/;
/** Programs that read or send a file: with these, a name such as .env is the file itself. */
const readers = new Set(["cat", "less", "more", "head", "tail", "bat", "cp", "mv", "ln", "scp", "rsync", "curl", "wget", "open", "vim", "vi", "nvim", "nano", "emacs", "code", "grep", "rg", "ag", "awk", "sed", "source", ".", "export", "tar", "zip",
  "gzip", "base64", "xxd", "hexdump", "strings", "python", "python3", "node", "ruby", "perl", "php", "ssh", "ssh-add", "ssh-keygen", "gpg", "tee", "echo", "diff", "git"]);
const keys = /(?:^|[/=@~])\.(?:ssh|aws|gnupg|netrc|env)(?:$|[/.])|(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)\b/;
const sql = /^(?:(?:drop|truncate)\s+(?:table|database|schema)\b|delete\s+from\b)/i;

/** What stands before a commit's message, whose words are only words. */
const unspoken = (words: string[]) => { const at = words.findIndex(word => /^(?:-[a-z]*m|--message.*)$/.test(word)); return at < 0 ? words : words.slice(0, at); };
/** It deletes, acts as the administrator, touches keys or saved sign-ins, or runs what it downloads or a program written on the line itself: it asks each time, also when the person asked for it to be run later. */
export function risky(line: string) {
  const commands = commandsOf(line), fetched = commands.some(({ program }) => downloads.has(program));
  return overwrites(line) || commands.some(({ program, words, text }) => alwaysRisky.has(program) || /^(?:mkfs|newfs)/.test(program) || words.some(word => word === "-delete" || /^--del/.test(word))
    || program === "kill" && /^[-%$\d]/.test(words[0] ?? "") || program === "defaults" && /^(?:write|delete)$/.test(words[0] ?? "")
    || program === "security" && /^(?:(?:find|delete|add|set|unlock|lock|dump|show)-|export$|import$)/.test(words[0] ?? "")
    || ["find", "fd", "ssh", "watch", "parallel"].includes(program) && words.some(word => alwaysRisky.has(word.split("/").at(-1)!))
    || program === "git" && (unspoken(words).some(word => /^(?:clean|reset|restore|rm|remove|drop|clear|-D|-f|--force.*)$/.test(word)) || words[0] === "checkout" && words.some(word => word === "--" || word === "."))
    || inline(program, words) || openEnded(program, words) || managers.has(program) && (words.some(word => removing.has(word) || removes.test(word)) || words.includes("down") && words.some(word => word === "-v" || word === "--volumes"))
    || fetched && (runners.test(program) || /^(?:\.{0,2}|~)\//.test(text))
    || readers.has(program) && words.some(word => keys.test(word))
    || sql.test(text) || /^(?:psql|mysql|mariadb|sqlite3|duckdb)$/.test(program) && /\b(?:drop|truncate)\s+(?:table|database|schema)\b|\bdelete\s+from\b/i.test(line));
}
/** Writes over a file (`>`, not `>>`), other than where output is thrown away. */
function overwrites(line: string) {
  const bare = line.replace(/"[^"]*"|'[^']*'/g, "_"), [name = "", next = ""] = line.trim().split(/\s+/);
  // "Move the toggle to Settings > Permissions" is a sentence, in any language.
  if (capital(name) && goesOn.test(next) || /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(name)) return false;
  return /^\s*:?\s*>\s*[^\s>&]+\s*$/.test(bare) || /[^>&=\-<]>(?![>&])\s*(?!\/dev\/(?:null|stdout|stderr|tty)\b)[^\s>&|;]/.test(bare.replace(/^\s*>.*$/, ""));
}

const elsewhere = new Set(["scp", "sftp", "rsync", "ssh", "nc", "ncat", "telnet", "mail", "sendmail", "mutt", "twine", "vercel", "netlify", "fly", "flyctl", "firebase", "wrangler", "heroku", "surge", "railway", "eas", "fastlane"]);
/** It sends or publishes something from here. No standing answer for a terminal covers it, but the person's own words for it do. */
export const weighty = (line: string) => risky(line) || /\b(?:curl|wget)\b[^|;&\r\n]*[$`]|\bopen\b[^|;&\r\n]*(?:\$\(|`)/.test(line) || commandsOf(line).some(({ program, words }) => elsewhere.has(program) && words.length > 0
  || program === "git" && unspoken(words).includes("push")
  || downloads.has(program) && words.some((word, index) => /^-[A-Za-z]*[dFT]/.test(word) || /^--(?:data|form|json|upload|post)/.test(word)
    || /^(?:-X|--request|--method)/.test(word) && !/^(?:GET|HEAD)$/i.test(word.replace(/^(?:-X|--request=?|--method=?)/, "") || words[index + 1] || ""))
  || program === "gh" && words.some(word => /^(?:create|merge|close|reopen|comment|edit|upload|review|run|rerun|sync|transfer|enable|disable|set|-X|-f|-F|--method)$/.test(word))
  || managers.has(program) && words.some(word => /^(?:publish|push|deploy|put-object|upload)$/.test(word)) || ["aws", "gsutil", "gcloud", "az"].includes(program) && words.some(word => /^(?:cp|mv|sync|rsync)$/.test(word))
  || ["npm", "pnpm", "yarn", "bun", "make", "just", "task"].includes(program) && /^(?:deploy|publish|release)/.test(words[0] === "run" ? words[1] ?? "" : words[0] ?? ""));

/** It begins as a shell takes something from its history, or as another agent takes a command. */
export const fromBang = (line: string) => /^\s*[!^]\S/.test(line);
/** It takes something from the shell's history (`!!`, `!rm`, `^old^new`), which nobody can see from here. */
export const fromHistory = (line: string) => /(?:^|[\s;&|(])!(?=[\w!$?-])|^\s*\^/.test(line);
/** It only answers a question some program asked. */
export const onlyAnswers = (line: string) => /^\s*(?:y(?:es)?|no?|a(?:ll)?|ok|\d{1,2})?\s*$/i.test(line);
