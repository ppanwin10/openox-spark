/** Decision 0298: what only shows something, and what would show a key or a password. */
import { filled, first, list, none, operands, pathOf, plain, runOf, sure, texts, wraps, type Args, type Run, type Simple, type Word } from "./shell-parse";
import { mildSetting, strongSetting } from "./shell-work";

/** These only show something, whatever comes after them. */
const looks = list(`ls ll la dir vdir exa eza lsd df stat pwd echo cat tac head tail cut tr nl column rev paste fold fmt comm cmp diff colordiff basename dirname realpath readlink
  which whereis where type whence help id groups whoami uname arch cal uptime w who last pgrep vm_stat iostat vmstat free lscpu lsblk lsusb lspci netstat lsof sw_vers system_profiler ioreg mdfind mdls
  locale tty true false : sleep clear [[ seq expr shasum md5 md5sum sha1sum sha256sum cksum sum strings hexdump od nm otool size nproc getconf dirs fg bg xcbeautify xcpretty shellcheck cd pushd popd wait top htop btop zcat zipinfo`);
/** Of these, what a file holds never shows: only its name, size or date. */
export const outside = list("ls ll la dir vdir exa eza lsd df du stat find fd tree basename dirname realpath readlink wc mdls test [ [[ file which mkdir rm rmdir unlink chmod chown touch");
/** These read files, names and settings of this computer and ask nobody else. */
export const atHome = list(`ls ll la dir stat pwd echo printf cat tac head tail cut tr nl column rev paste fold fmt comm cmp diff colordiff basename dirname realpath readlink which type mdfind mdls true false : clear [[ [ test seq expr
  shasum md5 md5sum sha1sum sha256sum cksum sum strings hexdump od xxd cd pushd popd wc grep egrep fgrep zgrep rg ag ack sed gsed awk gawk sort uniq find fd tree du df file date plutil jq json.tool zcat zipinfo less more bat sleep`);
export const touchy = /^(?:PATH|LD_\w+|DYLD_\w+|\w*PAGER|EDITOR|VISUAL|BASH_ENV|ENV|IFS|PROMPT\w*|PS\d|GIT_\w+|SHELL|ZDOTDIR|HOME|NODE_OPTIONS|PYTHON\w+|PERL5\w+|RUBY\w+)$/;
const secretName = /(?:TOKEN|SECRET|PASSW|PRIVATE_KEY|API_?KEY|ACCESS_KEY|CREDENTIAL|COOKIE|(?<!SSH_)AUTH|DATABASE_URL|DB_UR[IL]|CONNECTION_STRING|DSN$|_PAT$)/i;
/** Where keys, passwords and people's messages are kept: by the names such files have, and, as programs keep their sign-ins there too, anything hidden right in someone's home folder or in what an app stores for itself. */
const secretPath = new RegExp([String.raw`(?:^|[/=@~:])\.(?:ssh|aws|gnupg|netrc|env(?:rc)?|kube|azure|docker/config|npmrc|pypirc|pgpass|my\.cnf|git-credentials|\w*_history|zsh_sessions|password-store|vault-token)(?:$|[/.])`, String.raw`(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)\b`, String.raw`(?:^|/)(?:proc/[^/]+/environ|master\.passwd|shadow|wallet\.dat)$`, String.raw`^/dev/r?disk`,
  String.raw`^~/\.(?!(?:cache|Trash|npm/_logs|config/(?:nvim|ghostty|alacritty|kitty|karabiner|starship\.toml|zed/settings\.json)|vimrc|tmux\.conf|editorconfig|gitignore\w*|gitconfig|hushlogin|nvmrc|CFUserTextEncoding)(?:/|$))[\w-]`,
  String.raw`(?:^|/)Library/(?:Application Support|Containers|Group Containers|HTTPStorages|WebKit|Keychains|Messages|Mail|Safari|Cookies|Calendars|Accounts|IdentityServices|Metadata/CoreSpotlight)(?:/|$)`, String.raw`/(?:Login Data|Cookies|logins\.json|key4\.db)$`,
  String.raw`\.(?:pem|p12|p8|pfx|key|keychain(?:-db)?|mobileprovision|ovpn|kdbx?|gpg|asc|jks|keystore)$`, String.raw`(?:^|[/:])(?:[\w-]*[._-])?(?:secrets?|credentials?|passwords?)\.(?:ya?ml|json|txt|toml|ini|conf|cfg|csv|properties|plist|xml|md|db|sqlite)$`, String.raw`/(?:secrets?|credentials?|passwords?)$`,
  String.raw`(?:^|[/:])[^/]*(?:secret|credential|password|service[-_]?account|adminsdk|authkey)[^/]*\.(?:ya?ml|json|toml|ini|conf|cfg|csv|properties|plist|db|sqlite)$`].join("|"), "i");
const secretKind = /(?:^|\/|\*)\.(?:env|netrc|npmrc|pypirc|git-credentials|\*|pem|key|p12)|id_(?:rsa|ed25519)/i;
/** A name left open could turn out to be one of these. */
const secretFit = /(?:^|\/)\.[\w-]*[*?[{]|^(?:~|\/Users\/[^/]*|\/Users)?(?:\/Library)?(?:\/Application Support)?\/[^/]*[*?[{][^/]*\/(?!$)/;

const sedPiece = /^\s*(?:(?:\d+|\$|\/(?:[^/\\]|\\.)*\/)(?:,(?:\+?\d+|\$|\/(?:[^/\\]|\\.)*\/))?)?\s*!?\s*(?:[pdqnNDPhHgGx=l]|([sy])([^\w\s\\])(?:(?!\2)[^\\]|\\.)*\2(?:(?!\2)[^\\]|\\.)*\2[gpIi\d]*)?\s*$/;
const sedScripts = (args: Args) => { const named = args.flatMap((word, index) => word.text === "-e" || word.text === "--expression" ? [args[index + 1]] : []); return named.length ? named : [operands(args)[0]]; };
/** A script split where its pieces end, not inside what it looks for or puts there. */
const sedPieces = (script: string) => script.match(/(?:([sy])([^\w\s\\])(?:(?!\2)[^\\]|\\.)*\2(?:(?!\2)[^\\]|\\.)*\2|\/(?:[^/\\]|\\.)*\/|[^;\n])+/g) ?? [""];
export const scripted = (args: Args) => plain(args) && args.every(word => !word.text.startsWith("-") || word.text === "-" || /^(?:-[nErsuz]+|-e|--expression|--quiet|--silent|--regexp-extended|--posix)$/.test(word.text))
  && sedScripts(args).every(script => !!script?.sure && sedPieces(script.text).every(piece => sedPiece.test(piece)));
/** Whether a name is one of a file that holds keys, passwords or someone's messages, or could turn out to be one. */
const holds = (word: Word, place: string | undefined) => [word.text, !word.text.startsWith("-") && pathOf(word, place) || ""].some(path => secretPath.test(path)) || word.globs === true && secretFit.test(word.text);
export const all = /^(?:~|\/|~\/Library|\/Users(?:\/[^/]+)?|\/home(?:\/[^/]+)?|~\/\.config)\/?$/;
/** What these are given to read is on the screen afterwards. The options that take a word of their own, and whether the first name is what to look for rather than a file. */
const readers = new Map<string, readonly [values: string, sought: boolean]>([["cat tac rev comm cmp zcat less more plutil nm otool", "", false], ["jq sed gsed", "", true], ["awk gawk", "Fv", true], ["head", "nc", false], ["tail", "nbc", false], ["cut", "dfcb", false], ["nl", "bdfhilnpsvw", false], ["column", "sct", false], ["paste", "d", false],
  ["fold fmt", "wdt", false], ["diff colordiff", "UCL", false], ["strings", "nt", false], ["hexdump", "nsCe", false], ["od", "ANjt", false], ["xxd", "lsc", false], ["bat", "lrH", false], ["base64 json.tool textutil", "", false], ["sort", "ktST", false], ["uniq", "fsw", false], ["grep egrep fgrep zgrep", "ABCmed", true], ["rg ag ack", "ABCmegtTjMG", true]].flatMap(([names, values, sought]) =>
  (names as string).split(" ").map(name => [name, [values, sought]] as [string, [string, boolean]])));
/** The files among what a program is given, and what it is to look for in them. */
function givenTo(program: string, args: Args) {
  const [values, sought] = readers.get(program)!, given = args.some(word => /^(?:-e|-f|--regexp|--expression|--file)/.test(word.text)), end = args.findIndex(word => word.text === "--");
  return [args.filter((word, index) => word.text !== "--" && (end >= 0 && index > end || !word.text.startsWith("-") && !(/^-[a-zA-Z]+$/.test(args[index - 1]?.text ?? "") && values.includes(args[index - 1]!.text.at(-1)!)))), sought && !given ? 1 : 0] as const;
}
const filesOf = (program: string, args: Args) => { const [words, skip] = givenTo(program, args); return words.slice(skip); };
/** Searching everything of someone's shows what no name gives away. `place`: the folder it starts in where the line names none. */
export const everywhere = (program: string, args: Args, place?: string) => {
  const files = filesOf(program, args);
  return files.some(word => all.test(pathOf(word, place) ?? (/^\.\.(?:\/\.\.)*\/?$/.test(word.text) ? "~" : word.text)) || word.text === filled && !word.may?.[0]) || !files.length && place !== undefined && all.test(place)
    || args.some((word, index) => secretKind.test(/^(?:--(?:include|glob|iglob)|-g)$/.test(word.text) ? args[index + 1]?.text ?? "" : /^(?:--(?:include|i?glob)=|-g)(.+)/.exec(word.text)?.[1] ?? ""));
};
/** A name the shell only works out as it runs: nobody can say from the line what it shows. Where a loop goes through names that stand there, those are the names; behind a folder that is named, it is something in that folder. */
const unnamed = (program: string, args: Args, place: string | undefined) => readers.has(program) && filesOf(program, args).some(word => {
  if (word.sure) return false;
  const could = word.may?.length === 1 ? word.may[0]?.map(part => ({ ...part, text: word.text.replace(filled, part.text), sure: true })) : undefined;
  if (could) return could.some(part => holds(part, place));
  if (all.test(word.text.slice(0, word.text.indexOf(filled)))) return true;
  const at = word.text.lastIndexOf(filled), before = word.text.slice(0, at).replaceAll(filled, "");
  return !word.text.slice(at + 1).replaceAll("/", "") && (/^(?:\.{0,2}|\/)*$/.test(before) || all.test(before) || /(?:^|\/)\.[\w-]*$/.test(before));
});
/** What such a line reads can't be told from it: names worked out as it runs, or a search through everything someone has. */
export const readsAnything = ({ program, args, fed }: Run, from: Args, place: string | undefined, cautious: boolean): "files" | "everything" | undefined => !readers.has(program) || /^(?:sed|gsed)$/.test(program) && args.some(word => /^-i/.test(word.text)) ? undefined
  : /^(?:grep|egrep|fgrep|zgrep|rg|ag|ack)$/.test(program) && everywhere(program, args, place) ? "everything" : unnamed(program, [...args, ...from], place) || fed && cautious ? "files" : undefined;
export const git = (args: Args): boolean => {
  let at = 0;
  while (args[at] && args[at]!.text.startsWith("-")) { const option = args[at]!.text; if (/^(?:--no-pager|-P|--version|--help)$/.test(option)) at++; else if (/^(?:-C|--git-dir|--work-tree)$/.test(option)) at += 2; else return false; }
  const [verb, ...rest] = args.slice(at), words = texts(rest), lists = (extra: RegExp) => words.every(word => extra.test(word));
  if (!verb) return at > 0;
  if (words.some(word => /^(?:--out|--ext|-O|--open|--textconv)/.test(word)) || !plain(rest)) return false;
  switch (verb.text) {
    case "branch": return lists(/^(?:-a|-r|-v|-vv|-l|--all|--remotes|--list|--show-current|--verbose|--(?:no-)?(?:contains|merged)(?:=.*)?|--sort=.*|--format=.*|--column.*|--color.*)$/) || words.includes("--list");
    case "tag": return !words.length || /^(?:-l|--list|-n\d*|--contains|--sort=.*|--points-at)$/.test(words[0]!);
    case "remote": return !words.length || /^(?:-v|--verbose|show|get-url)$/.test(words[0]!);
    case "stash": return /^(?:list|show)$/.test(words[0] ?? "");
    case "config": return !words.some(word => /extraheader|regexp|token|passw|credential|secret/i.test(word)) && (words.length === 1 && /^[\w-]+\.[\w.-]+$/.test(words[0]!) || words.some(word => /^(?:--get.*|--list|-l|get|list)$/.test(word)) && !words.some(word => /^(?:--unset.*|--add|--replace-all|--edit|-e|set|unset)$/.test(word)));
    case "worktree": case "submodule": case "notes": case "bisect": return /^(?:list|status|show|log)$/.test(words[0] ?? "");
    case "reflog": return !words.length || words[0] === "show";
    case "symbolic-ref": return operands(rest).length === 1 && !words.some(word => /^-[dm]/.test(word));
    default: return list("status log diff show shortlog blame annotate describe rev-parse rev-list ls-files ls-tree cat-file name-rev merge-base cherry grep count-objects var version help whatchanged check-ignore check-attr for-each-ref").has(verb.text);
  }
};
const packages = first("ls list ll la outdated view info show v why explain root prefix bin search help -v --version");
export const github = (args: Args) => {
  const [noun = "", verb = ""] = texts(args);
  if (noun === "api") return !texts(args).slice(1).some((word, index, all) => /^(?:-f|-F|--field|--raw-field|--input)/.test(word) || /^(?:-X|--method)/.test(word) && !/^(?:GET)?$/i.test(word.replace(/^(?:-X|--method=?)/, "") || all[index + 1] || ""));
  return noun === "status" || noun === "search" || noun === "--version" || noun === "auth" && verb === "status" && none(/^(?:-t|--show-token)/)(args) || list("pr issue run repo release workflow gist label cache").has(noun) && list("list ls view status checks diff watch").has(verb);
};
const searches = (program: string, more = /^$/) => (args: Args, place?: string) => !everywhere(program, args, place) && none(more)(args);
/** These only show something with the right words after them. */
const looksIf = new Map<string, (args: Args, place?: string) => boolean>(Object.entries({
  // With `e`, or -E, it also shows what the programs were started with, keys among it.
  ps: args => args.every((word, index) => word.sure && (/^-\w*[oOpuUtgGCq]$/.test(args[index - 1]?.text ?? "") || !(word.text.startsWith("-") ? /E/ : /e/).test(word.text))),
  sort: args => plain(args) && none(/^(?:-[a-zA-Z]*o|--o|--comp)/)(args), test: args => !texts(args).some(text => /`|\$\(/.test(text)), "[": args => !texts(args).some(text => /`|\$\(/.test(text)), read: args => args.every(word => /^(?:-[a-zA-Z]+|\w+)$/.test(word.text)),
  printf: args => !/^-v/.test(args[0]?.text ?? ""), print: none(/^-[a-zA-Z]*[PzsSvu]/), man: args => args.length > 0 && args.every(word => /^[\w.:+-]+$/.test(word.text) && !word.text.startsWith("-")), whatis: none(/^-/), apropos: none(/^-/), less: args => plain(args) && args.every(word => !/^\+/.test(word.text) && (!word.text.startsWith("-") || /^-[NSRFXeEiIgGmMnq]+$/.test(word.text))),
  more: args => plain(args) && none(/^[-+]/)(args), bat: args => plain(args) && args[0]?.text !== "cache" && none(/^--(?:pager|config|generate)/)(args), file: args => plain(args) && none(/^(?:-[a-zA-Z]*[Cmf]|--(?:compile|magic|files))/)(args), wc: none(/^--files0/), du: none(/^--(?:files0|exclude-from)|^-X/), tree: args => plain(args) && none(/^-o/)(args), jq: args => plain(args) && !texts(args).some(text => /\benv\b|\$ENV/.test(text)) && none(/^(?:-f|--from-file|-L)/)(args),
  hash: args => !args.length, jobs: none(/^-x/), dig: sure, nslookup: sure, host: sure, ping: sure, traceroute: sure, arp: none(/^-[a-zA-Z]*[dsS]/), ss: none(/^(?:-[a-zA-Z]*K|--kill)/), journalctl: none(/^--(?:vac|rot|fl|sync|relinq|setup|update)/),
  grep: (args, place) => !(args.some(word => /^-[a-zA-Z]*[rR]|^--(?:recursive|dereference)/.test(word.text)) && everywhere("grep", args, place)), egrep: searches("grep"), fgrep: searches("grep"), zgrep: searches("grep"), uniq: args => operands(args).length < 2, xxd: args => none(/^-r/)(args) && operands(args).length < 2,
  find: args => {
    // What is run for each of them may only tell about it.
    const at = args.findIndex(word => word.text === "-exec"), ran = at < 0 ? [] : args.slice(at + 1), end = ran.findIndex(word => word.text === ";" || word.text === "+"), told = ran.slice(0, end), after = at < 0 ? args : [...args.slice(0, at), ...ran.slice(end + 1)];
    return plain(args) && none(/^-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$/)(after) && (at < 0 || end > 0 && told.every(word => word.sure) && /^(?:ls|du|stat|file|wc|basename|dirname|mdls|shasum|md5)$/.test(told[0]!.text) && told.slice(1).every(word => word.text === "{}" || /^-[a-zA-Z0-9]+$/.test(word.text) && !/^-f$/.test(word.text)));
  }, fd: args => plain(args) && none(/^(?:-x|-X|--exec)/)(args),
  rg: (args, place) => plain(args) && searches("rg", /^--(?:pre|hostname-bin)/)(args, place), ag: (args, place) => plain(args) && searches("ag", /^--pager/)(args, place), ack: (args, place) => plain(args) && searches("ack", /^--(?:pager|ackrc)/)(args, place), sed: scripted,
  awk: args => { const at = args.findIndex(word => !/^(?:-F.*|-v|--)$/.test(word.text) && !/^\w+=/.test(word.text)), program = args[at]; return !!program?.sure && !program.text.startsWith("-") && !/\bprint(?:f)?\b[\s\S]*>|\||@|\bsystem\b|\bgetline\b|\bclose\b|\b(?:ENVIRON|ARG[VC])\b/.test(program.text); },
  tee: args => operands(args).every(word => /^\/dev\/(?:null|tty|stdout|stderr)$/.test(word.text)), date: args => args.some(word => /^-(?:j|d)|^--date/.test(word.text)) || args.every(word => /^[-+]/.test(word.text) && !/^(?:-s|--set)/.test(word.text)),
  networkQuality: args => !args.length, memory_pressure: args => !args.length || args[0]!.text === "-Q", crontab: args => args.length === 1 && args[0]!.text === "-l", whois: sure, dscacheutil: args => args[0]?.text === "-q", pkgutil: args => /^--(?:pkgs|pkg-info|files|pkgs-info|file-info|check-signature)/.test(args[0]?.text ?? ""), mas: first("list outdated search info version"),
  bc: args => args.every(word => /^-[lqs]+$/.test(word.text)), textutil: args => sure(args) && args.some(word => word.text === "-stdout") && none(/^-(?:output|outputdir|rename)$/)(args),
  base64: none(/^(?:-[a-zA-Z]*o|--output)/), "json.tool": args => operands(args).length < 2, nvm: first("ls list current version which"), ffprobe: args => sure(args) && !texts(args).some(text => /:\/\//.test(text)), sips: args => args.length > 2 && /^(?:-g|--getProperty)$/.test(args[0]!.text) && args.every((word, index) => word.sure && (index % 2 === 0 && index < args.length - 1 ? /^(?:-g|--getProperty)$/.test(word.text) : true) || !word.text.startsWith("-")),
  openssl: args => first("x509 dgst verify crl")(args) && sure(args) && none(/^-(?:out|signkey|CA\w*|key|sign|prverify|engine|provider\S*|passin|hmac|mac\w*)$/)(args), sqlite3: args => { const [file, query, ...more] = operands(args); return !!file?.sure && !!query?.sure && !more.length && args.every(word => !word.text.startsWith("-") || /^-(?:readonly|header|column|csv|json|table|line|list|box|markdown)$/.test(word.text))
    && /^\s*(?:select\b|explain\b|\.(?:tables|schema|indexes|databases)\b)/i.test(query.text) && !/;\s*\S|\b(?:writefile|load_extension|edit|readfile|fts3_tokenizer)\s*\(/i.test(query.text); },
  hostname: args => args.every(word => /^-[sfId]$/.test(word.text)), set: args => args.length > 0 && args.every((word, index) => /^[-+][euxvf]*o?$/.test(word.text) || /^[-+]\w*o$/.test(args[index - 1]?.text ?? "") && /^(?:pipefail|errexit|nounset|xtrace|verbose|noglob)$/.test(word.text)),
  unset: args => args.every(word => word.sure && !touchy.test(word.text)), export: args => args.length > 0 && args.every(word => /^[A-Za-z_]\w*=/.test(word.text) && !touchy.test(word.text.split("=")[0]!) && (mildSetting.test(word.text.split("=")[0]!) || !strongSetting.test(word.text.split("=")[0]!))),
  plutil: args => plain(args) && (args[0]?.text === "-p" || args[0]?.text === "-lint" || args[0]?.text === "-extract" && args[2]?.text === "raw" || args.some((word, index) => word.text === "-o" && args[index + 1]?.text === "-")),
  defaults: args => first("read read-type find domains help")(args) && (args[0]!.text !== "read" || operands(args.slice(1)).length > 0 || args.some(word => /^-(?:g|globalDomain|app)$/.test(word.text))), sysctl: none(/^-w|=/), pmset: args => /^-g/.test(args[0]?.text ?? ""), networksetup: args => /^-(?:get(?!\w*password)|list|show|is)/i.test(args[0]?.text ?? ""), systemsetup: args => /^-get/.test(args[0]?.text ?? ""),
  scutil: args => /^--(?:get|dns|proxy|nwi)$/.test(args[0]?.text ?? ""), launchctl: first("list blame managername"), diskutil: args => /^(?:list|info)$/.test(args[0]?.text ?? "") || /^(?:apfs|cs)$/i.test(args[0]?.text ?? "") && args[1]?.text === "list",
  tmutil: first("listbackups latestbackup status destinationinfo listlocalsnapshots isexcluded version"), hdiutil: first("info imageinfo"), log: first("show stats stream help"), softwareupdate: args => args.length > 0 && args.every(word => /^(?:-l|--list|--history)$/.test(word.text)),
  csrutil: first("status"), spctl: args => args.length > 0 && args.every(word => !word.text.startsWith("-") || /^(?:--status|-a|--assess|-v+|--verbose.*|-t|--type)$/.test(word.text)), xattr: args => plain(args) && none(/^-[a-z]*[wdc]/)(args), ifconfig: args => args.length < 2, ipconfig: args => /^get/.test(args[0]?.text ?? ""), ip: args => !texts(args).some(text => /^(?:add|del|delete|set|change|replace|flush|up|down|exec|attach|save|restore)$/.test(text)),
  route: args => args.find(word => !word.text.startsWith("-"))?.text === "get", nc: args => sure(args) && args.some(word => /^-[a-z]*z/.test(word.text)), codesign: args => args.some(word => /^(?:-d|-v|-dv|--display|--verify)/.test(word.text)) && args.every((word, index) => !/^(?:-s|--sign|-f|--force|--remove|--extract|--file-list|--entitlements|-r)/.test(word.text) || word.text === "--entitlements" && /^:?-$/.test(args[index + 1]?.text ?? "")), lipo: args => texts(args).some(text => /^-(?:info|archs)$/.test(text)),
  tar: args => /^-?[tvzjJf]*t[tvzjJf]*$/.test(args[0]?.text ?? "") && args.slice(1).every(word => !word.text.startsWith("-") || /^-(?:[vzjJ]+|f|C)$/.test(word.text)), unzip: args => /^-[lvtZ]/.test(args[0]?.text ?? ""), gzip: args => /^-[lt]/.test(args[0]?.text ?? ""), kill: args => /^-(?:0|l)$/.test(args[0]?.text ?? ""),
  git, npm: packages, pnpm: packages, yarn: packages, bun: args => args[0]?.text === "pm" && args[1]?.text === "ls" || /^(?:-v|--version)$/.test(args[0]?.text ?? ""),
  brew: args => first("list ls info abv search outdated leaves deps uses desc config commands doctor log cat formulae casks missing options --version -v --prefix --cellar --repository")(args) || args[0]?.text === "services" && args[1]?.text === "list" || args[0]?.text === "tap" && args.length === 1,
  pip: first("list show freeze check --version"), pip3: first("list show freeze check --version"), gem: first("list info search outdated env --version"), cargo: first("--version search -V"), go: args => args[0]?.text === "version" || first("env list")(args) && none(/^-(?:w|u|toolexec)/)(args), rustup: first("show --version"),
  docker: args => first("ps images logs stats top port version info diff search events --version")(args) || first("container image volume network context system")(args) && /^(?:ls|list|logs|top|stats|df|info)$/.test(args[1]?.text ?? "") || args[0]?.text === "compose" && /^(?:ps|logs|ls|images|top|version)$/.test(args[1]?.text ?? ""),
  kubectl: args => (first("get describe logs top version explain api-resources cluster-info")(args) || args[0]?.text === "config" && /^(?:view|get-contexts|current-context)$/.test(args[1]?.text ?? "")) && none(/(?:^|,)secrets?(?:[/,.]|$)|^--raw/)(args), gh: github,
  xcrun: args => /^(?:--find|-f|--show-sdk-\w+(?:-\w+)*|--version)$/.test(args[0]?.text ?? "") || args[0]?.text === "simctl" && /^(?:list|listapps|appinfo|getenv|get_app_container|help)$/.test(args[1]?.text ?? "") || !!args[0]?.sure && !args[0].text.startsWith("-") && args.length === 2 && /^(?:--version|-version)$/.test(args[1]!.text),
  xcodebuild: args => /^-(?:version|list|showsdks|showBuildSettings|showdestinations)$/.test(args.find(word => /^-(?:version|list|show)/.test(word.text))?.text ?? "") && !texts(args).some(text => /^(?:build|test|clean|archive|install|-exportArchive)$/.test(text)), "xcode-select": args => /^(?:-p|--print-path|--version|-v)$/.test(args[0]?.text ?? ""),
  systemctl: args => /^(?:status|show|cat|list-|is-)/.test(args.find(word => !word.text.startsWith("-"))?.text ?? ""), apt: first("list show search policy"), dpkg: args => /^-(?:l|L|s|S)$/.test(args[0]?.text ?? ""),
} satisfies Record<string, (args: Args, place?: string) => boolean>));
for (const [name, same] of [["gawk", "awk"], ["gsed", "sed"], ["podman", "docker"]] as const) looksIf.set(name, looksIf.get(same)!);
const asksVersion = (args: Args) => args.length === 1 && /^(?:--version|-V|-version|--help|version)$/.test(args[0]!.text) || args.length === 1 && args[0]!.text === "-v";
const versioned = list("ssh openssl node python python3 ruby perl php java javac swift swiftc rustc clang gcc cc g++ make cmake deno npx tsc bash zsh sh ffmpeg ffprobe convert magick psql mysql sqlite3 terraform helm aws gcloud az code copilot claude");

/** The file named here that holds secrets, or true where only a name for one is used. */
export function secretIn(simple: Simple, place: string | undefined) {
  const at = simple.words.findIndex(word => !wraps.has(word.text)), program = simple.words[at]?.text.split("/").at(-1) ?? "";
  const given = simple.words.slice(at + 1), run = runOf(simple), target = /^(?:cp|mv|ln|rsync|ditto)$/.test(program) || run?.program === "venv" || program === "git" && given.some(word => word.text === "clone") ? operands(given).at(-1) : undefined;
  const [words, skip] = run && readers.has(run.program) ? givenTo(run.program, run.args) : [[], 0], sought = skip ? words[0] : undefined;
  // What is written there isn't shown, and what is looked for isn't a file.
  const read = outside.has(program) || /^(?:tee|sed)$/.test(program) && (program === "tee" || given.some(word => /^-i/.test(word.text))) ? [] : given.filter((word, index) => word !== target && word !== sought && !(/^(?:curl|wget)$/.test(program) && /^(?:-[a-zA-Z#]*[oO]|--output)$/.test(given[index - 1]?.text ?? "")));
  // Everything someone has, copied, has their keys in it.
  if (/^(?:cp|rsync|ditto|zip|tar)$/.test(program) && !(program === "tar" && !/^-?\w*c/.test(given[0]?.text ?? ""))) {
    const from = given.findIndex(word => /^(?:-C|--directory)$/.test(word.text)), base = program === "tar" && from >= 0 && given[from + 1]?.sure ? pathOf(given[from + 1]!, place) : place;
    const taken = given.filter((word, index) => word !== target && !word.text.startsWith("-") && !(from >= 0 && index === from + 1)).find(word => all.test(pathOf(word, base) ?? word.text));
    if (taken) return { text: "~", sure: true };
  }
  return [...read, ...simple.from].find(word => holds(word, place)) ?? simple.uses.some(name => secretName.test(name));
}
/** These hand on the names of files that are in plain sight: a folder's, or those of one kind. */
const hands = (simple: Simple, place?: string) => {
  const run = runOf(simple), words = run ? texts(run.args) : [];
  if (!run) return !simple.words.length;
  const kind = words[words.findIndex(word => /^-i?name$/.test(word)) + 1] ?? "";
  return run.fed || list("cd clear sort uniq head tail xargs").has(run.program) || run.program === "ls" && !words.some(word => /^-[a-zA-Z]*[aAR]|^--(?:almost-)?all/.test(word)) || run.program === "find" && words.some(word => /^-i?name$/.test(word)) && /^[\w*?-]*\.\w+$/.test(kind) && !kind.startsWith(".")
    || run.program === "git" && words.some(word => /^(?:ls-files|--name-only)$/.test(word)) || /^(?:rg|grep)$/.test(run.program) && words.some(word => /^(?:--files|-[a-zA-Z]*l|--files-with-matches)$/.test(word)) || run.program === "echo" && run.args.every(word => word.sure && !holds(word, place));
};
/** Whether a line could hand a secret to a program that is only given names: one that names such a place, goes through everything, or makes the names up. */
export const wary = (commands: Simple[], place?: string) => commands.some(simple => runOf(simple)?.fed) && commands.some(simple => !hands(simple, place) || simple.words.slice(1).some(word => holds(word, place) || word.text !== "" && !word.text.startsWith("-") && all.test(pathOf(word, place) ?? word.text)));
/** Whether it is known what a program does with the files it is given. */
export const understood = (program: string) => looks.has(program) || looksIf.has(program);
/** `cautious`: see `wary`. */
export function onlyLooks(simple: Simple, place?: string, cautious = false) {
  const lost = (word: Word) => word.sure && /^\/dev\/(?:null|tty|stdout|stderr)$/.test(word.text);
  if (![...simple.writes, ...simple.adds].every(lost) || simple.sets.some(name => touchy.test(name)) || secretIn(simple, place) || simple.from.some(word => /^\/dev\/(?:tcp|udp)\//.test(word.text))) return false;
  if (!simple.words.length) return true;
  const run = runOf(simple);
  if (!run || simple.sets.some(name => touchy.test(name)) || unnamed(run.program, [...run.args, ...simple.from], place) || run.fed && cautious && readers.has(run.program)) return false;
  const when = looksIf.get(run.program), args = run.fed ? [...run.args, { text: filled, sure: false, may: [[]] }] : run.args;
  return looks.has(run.program) || when?.(args, place) === true || !run.fed && (versioned.has(run.program) || when !== undefined) && asksVersion(run.args) || !run.fed && run.args.length === 1 && run.args[0]!.text === "--version" && /^[a-z][\w-]*$/.test(run.program);
}
