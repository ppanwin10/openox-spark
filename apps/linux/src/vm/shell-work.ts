/** Decision 0298: everyday work that stays on this computer and destroys nothing. For a tool that runs a project, only what is listed here counts: an option can name other code, other settings or another
 * place, and new ones come with every version. */
import { isTerminalName } from "./terminal-screen";
import { filled, first, list, none, operands, plain, sure, texts, type Args } from "./shell-parse";

/** A name inside the project: not the way out of it, nor something that is set to a value. */
const within = (text: string) => text !== "" && !/^[/~-]|(?:^|\/)\.\.(?:\/|$)|[=`\n]|:\/\/|\$\(/.test(text) && !text.includes(filled);
/** What an option may be set to: no place outside, and nothing that is run. */
const mild = (text: string) => !/^[/~]|^@(?![\w.-]+\/[\w.-]+$)|(?:^|[/=:,])\.\.(?:\/|$)|[=:,@][/~]|[`\n]|:\/\/|\$\(/.test(text) && !text.includes(filled);
/** Of the words handed on to a script of the project, these would have it load or run something else. */
const loads = /^--?(?:c|config\w*|require|r|import|loader|preload|plugin\w*|rulesdir|resolve-plugins\S*|exec\w*|eval|e|command|shell|script-shell|node-options|globalSetup|setupFiles\w*|transform|env-file|prefix|cwd|root\w*)(?:=|$)/i;
const handed = (args: Args) => args.every(({ text, sure }) => sure && !loads.test(text) && (/^--?[\w-]+$/.test(text) || (text.startsWith("-") ? mild(text) : within(text))));
const never = /(?!)/;
type Tool = { flags?: RegExp; values?: RegExp; anywhere?: RegExp; names?: (text: string, index: number) => boolean };
/** `flags` stand alone, `values` and `anywhere` take the next word, inside the project or wherever; `names`: what else may stand there. After `--` come words for what is run. */
const tool = ({ flags = never, values = never, anywhere = never, names = within }: Tool) => (args: Args): boolean => {
  const end = args.findIndex(word => word.text === "--"), own = end < 0 ? args : args.slice(0, end);
  for (let at = 0, named = 0; at < own.length; at++) {
    const { text, sure } = own[at]!, next = own[at + 1];
    if (!sure) return false;
    if (values.test(text) || anywhere.test(text)) { if (!next?.sure || !next.text || values.test(text) && !mild(next.text)) return false; at++; continue; }
    if (/^[-+]./.test(text) ? !flags.test(text) || !mild(text) : !flags.test(text) && !names(text, named++)) return false;
  }
  return end < 0 || handed(args.slice(end + 1));
};
const after = (verbs: string, more: (args: Args) => boolean) => { const known = first(verbs); return (args: Args) => known(args) && more(args.slice(1)); };
/** What these words of a project do goes beyond it, or takes something away; `clears`: what was only built there. */
export const publishes = /(?:^|[:_.-])(?:deploy|publish|release|upload|push|ship)(?:$|[:_.-])/i, clears = /(?:^|[:_.-])(?:dist|very|real)?(?:clean|clobber|mrproper)(?:$|[:_.-])/i, removes = /(?:^|[:_.-])(?:drop|reset|wipe|purge|destroy|delete|remove|nuke|rollback|uninstall)(?:$|[:_.-])/i;
const beyond = (text: string) => publishes.test(text) || clears.test(text) || removes.test(text) || /^install/i.test(text);
const anyName = (text: string) => !text.startsWith("-");

/** A script of the project, by its name. */
const scripts = (verbs: string, bare = "") => {
  const flags = /^(?:-s|-r|-ws|--(?:silent|if-present|workspaces|recursive|parallel|stream|color|no-color|loglevel=\w+|workspace=[\w@/.-]+|filter=[\w@/.*!…-]+))$/, values = /^(?:-w|-F|--workspace|--filter)$/;
  return (args: Args) => {
    const words = args.filter((word, index) => !flags.test(word.text) && !values.test(word.text) && !values.test(args[index - 1]?.text ?? "")), [verb = "", script] = texts(words), runs = /^(?:run|run-script)$/.test(verb);
    return !beyond(runs ? script ?? "" : verb) && (runs ? !!script && script !== "env" && /^[\w:.@-]+$/.test(script) && !/\.\w{1,4}$/.test(script) : list(verbs).has(verb) || list(bare).has(verb)) && tool({ flags, values })(args);
  };
};
const jest = tool({ flags: /^(?:-[iuobv]|-w\d+|--(?:watch|watchAll|coverage|ci|runInBand|silent|verbose|bail|onlyChanged|passWithNoTests|no-cache|forceExit|detectOpenHandles|updateSnapshot|colors|json|maxWorkers=[\d%]+|testTimeout=\d+))$/, values: /^(?:-t|-w|--(?:testNamePattern|testPathPattern|maxWorkers|testTimeout|selectProjects))$/ });
const pythonTests = tool({ flags: /^(?:-(?:q+|v+|x|s|l|r\w*|n\d+)|--(?:lf|ff|last-failed|failed-first|co|collect-only|sw|stepwise|nf|no-header|no-summary|exitfirst|verbose|quiet|disable-warnings|strict-markers|no-cov|(?:tb|color|capture)=\w+|(?:maxfail|durations)=\d+|cov(?:=[\w./-]+)?|cov-report(?:=[\w-]+)?))$/, values: /^(?:-[kmn]|--(?:maxfail|durations|tb))$/ });
/** Only these words of a build say how it is signed and numbered; the others can name a program. */
const buildSetting = /^(?:CODE_SIGN(?:_IDENTITY|_STYLE)?|CODE_SIGNING_(?:ALLOWED|REQUIRED)|DEVELOPMENT_TEAM|MARKETING_VERSION|CURRENT_PROJECT_VERSION|ONLY_ACTIVE_ARCH|ARCHS|COMPILER_INDEX_STORE_ENABLE|ENABLE_\w+|SWIFT_VERSION|SWIFT_OPTIMIZATION_LEVEL|GCC_OPTIMIZATION_LEVEL|DEBUG_INFORMATION_FORMAT)=[\w .,:-]*$/;
/** Runs when it is opened, whatever opens it. */
const runsWhenOpened = /\.(?:app|command|tool|sh|zsh|bash|terminal|pkg|mpkg|workflow|action|scptd?|applescript|jar|pyw?|rb|pl|prefPane|mobileconfig|shortcut|appex|kext|qlgenerator|saver|safariextz|crx|vsix|exe|url|webloc|inetloc|fileloc|desktop|dmg|iso)\/?$/i;
const opens = (args: Args) => {
  const app = args.findIndex(word => word.text === "-a"), name = args[app + 1]?.text ?? "";
  if (!sure(args) || app >= 0 && (!/^(?:[\w .&+-]+|\/(?:System\/)?Applications\/(?:Utilities\/)?[^/]+\.app\/?)$/.test(name) || name.startsWith("-") || isTerminalName(name.replace(/^.*\/|\.app\/?$/g, "")))) return false;
  return args.every(({ text }, index) => app >= 0 && index === app + 1 || /^-(?:a|g|j|n|R|e|t|F|W)$/.test(text) || !text.startsWith("-") && (/^\/(?:System\/)?Applications\/(?:Utilities\/)?[^/]+\.app\/?$/.test(text) && !isTerminalName(text.replace(/^.*\/|\.app\/?$/g, "")) || !runsWhenOpened.test(text) && (!/^[a-z][\w+.-]*:/i.test(text) || /^(?:https?|mailto):/i.test(text))));
};
/** That a file of one's own may be run, or is only for oneself to write. */
export const letsRun = (args: Args) => plain(args) && args.length > 1 && /^(?:[ugoa]*\+x|[67]00|644|755)$/.test(args[0]!.text) && none(/^-/)(args);
const bare = (args: Args) => args.every(word => word.sure && !/^[-+]/.test(word.text));
/** Not into someone's whole home folder, nor the folder above. */
const wide = (args: Args, option: RegExp) => args.some((word, index) => option.test(word.text) && /^(?:~|\/|\.\.)?\/?$/.test(args[index + 1]?.text ?? ""));
const files = (options: RegExp, values = never) => (args: Args) => plain(args) && args.every(({ text }, index) => !text.startsWith("-") || text === "-" || options.test(text) || values.test(text) || index > 0 && values.test(args[index - 1]!.text));
/** Git's own way in: `-C there` and what only decides how it shows things come before the word that counts. */
export function gitWords(args: Args): { folder?: Args[number]; words: Args } {
  let at = 0, folder: Args[number] | undefined;
  for (; args[at]?.text.startsWith("-"); at++) { if (args[at]!.text === "-C") folder = args[++at]; else if (!/^(?:--no-pager|-P)$/.test(args[at]!.text)) break; }
  return { ...folder ? { folder } : {}, words: args.slice(at) };
}
const gitWork = (args: Args) => {
  const [verb = "", ...rest] = texts(gitWords(args).words);
  // Only where these letters mean something that runs or is lost: `switch -c` makes a branch, `clone -c` sets what Git runs.
  const refused = /^(?:clone|fetch|pull|ls-remote|submodule)$/.test(verb) ? /^(?:-c|-u|-f)$/ : verb === "rebase" ? /^-x/ : verb === "add" || verb === "commit" || verb === "stash" ? /^$/ : /^-[fMC]$/;
  if (!plain(args) || rest.some(word => refused.test(word) || /^(?:--conf|--up|--rec|--ex|--template|--force|ext::|--reference|--separate|--filter)/.test(word))) return false;
  if (verb === "remote") return rest[0] === "add";
  if (verb === "restore") return rest.includes("--staged") && !rest.some(word => /^(?:--worktree|-W|--source|-s)/.test(word));
  if (verb === "reset") return !rest.some(word => /^--(?:hard|merge|keep)$/.test(word));
  return list("add commit switch checkout branch stash merge pull fetch clone init rebase cherry-pick revert tag worktree mv am apply ls-remote").has(verb) || verb === "submodule" && /^(?:update|init|add|sync)$/.test(rest[0] ?? "");
};
const inPlace = (args: Args) => args.filter((word, index) => !/^-i/.test(word.text) && !(word.text === "" && args[index - 1]?.text === "-i"));

/** `scripted`: what `sed` is told to do only changes what goes through it. */
export const localWork = (scripted: (args: Args) => boolean) => new Map<string, (args: Args) => boolean>(Object.entries({
  mkdir: files(/^-[pvm]+$/), chmod: letsRun, touch: files(/^-[camhtdrA]+$/), cp: files(/^-[RrapPvnfiHLXc]+$/), mv: files(/^-[nvfi]+$/), ln: files(/^-[sfhnvF]+$/), tee: files(/^-[ai]+$/), plutil: plain, say: tool({ flags: /^--(?:progress|interactive)$/, anywhere: /^-[vr]$/, names: anyName }),
  zip: files(/^(?:-[rqyjo0-9v]+)$/, /^-[xi]$/), gzip: files(/^(?:-[kqvcd1-9]+|--(?:keep|best|fast|quiet|verbose|decompress|stdout))$/), gunzip: files(/^(?:-[kqvc]+|--(?:keep|quiet|verbose|stdout))$/), unzip: args => files(/^-[qnjvLaCB]+$/, /^-[dx]$/)(args) && !wide(args, /^-d$/),
  tar: args => !wide(args, /^-C$|^--directory$/) && plain(args) && args.every(({ text }, index) => (index ? /^-(?:[cxzjJvpkmOa]+f?|f|C)$/ : /^-?(?:[cxzjJvpkmOa]+f?|f)$/).test(text) || index > 0 && (!text.startsWith("-") || text === "-") || /^--(?:exclude|strip-components)=|^--(?:exclude|directory|keep-old-files|gzip|verbose|no-same-owner)$/.test(text)),
  open: opens, code: bare, vim: bare, vi: bare, nano: bare, sort: args => plain(args) && none(/^--comp/)(args), sed: args => plain(args) && args.every(word => !word.text.startsWith("-") || word.text === "-" || /^(?:-[nErsuzi]+|-i\.\w+|-e)$/.test(word.text)) && scripted(inPlace(args)), caffeinate: args => args.every(word => /^(?:-[dimsut]+|\d+)$/.test(word.text)),
  rsync: args => files(/^(?:-[avzrptgoDhPnuxHlKLuic]+|--(?:archive|verbose|progress|stats|dry-run|ignore-existing|human-readable|partial|checksum|times|recursive|update|exclude=.*|include=.*))$/, /^--(?:exclude|include)$/)(args) && sure(args) && !operands(args).some(word => /^[^/]*:/.test(word.text)),
  curl: args => sure(args) && args.every(({ text }, index) => { const before = args[index - 1]?.text ?? "", value = /^(?:-[fsSLIgvi]*[oHwAmX]|--(?:output|header|write-out|user-agent|max-time|connect-timeout|retry|retry-delay|url|request))$/;
    if (index && value.test(before)) return /H$|^--header$/.test(before) ? !/^@|^\s*(?:authorization|cookie|proxy-authorization|[\w-]*(?:token|key|secret))\s*:/i.test(text) : /w$|^--write-out$/.test(before) ? !/^@|%output|%\{(?:header_json|certs)/.test(text) : true;
    return value.test(text) || /^(?:-[fsSLIgviO#46]+|--(?:fail|silent|show-error|location|head|include|compressed|remote-name|progress-bar|globoff|http1\.1|http2|ipv4|ipv6|verbose|fail-with-body|no-progress-meter))$/.test(text) || !text.startsWith("-") && !/^(?:file|ftp|scp|sftp|smb|telnet|gopher|dict|ldap):/i.test(text); }),
  wget: args => sure(args) && files(/^(?:-(?:q|nv|nc|c|N|S|v|4|6)|--(?:quiet|no-verbose|no-clobber|continue|show-progress|spider|tries=\d+|timeout=\d+))$/, /^-[OPTt]$/)(args),
  textutil: args => sure(args) && args[0]?.text === "-convert" && none(/^-(?:rename|outputdir|extension|encoding)$/)(args.slice(1)), sips: args => sure(args) && args.some((word, index) => /^(?:-o|--out)$/.test(word.text) && !!args[index + 1]) && none(/^(?:-j|--js|-O|--optimizeColorForSharing)$/)(args), qlmanage: args => /^-[pt]$/.test(args[0]?.text ?? "") && args.slice(1).every(word => word.sure && !word.text.startsWith("-")),
  git: gitWork,
  make: tool({ flags: /^(?:-(?:j\d*|k|s|n|B|w)|--(?:silent|quiet|keep-going|dry-run|always-make|no-print-directory|jobs=\d+))$/, values: /^(?:-C|--directory)$/, names: text => within(text) && !beyond(text) }), ninja: tool({ flags: /^(?:-(?:j\d+|k\d+|v|n)|--(?:verbose|quiet))$/, values: /^-[Cjk]$/ }),
  cmake: tool({ flags: /^(?:-D(?:CMAKE_BUILD_TYPE|CMAKE_EXPORT_COMPILE_COMMANDS|BUILD_\w+|[A-Z][A-Z0-9]*_(?:BUILD|ENABLE|WITH)_\w+)(?::\w+)?=\w+|-j\d*|-W(?:no-)?\w+|--(?:verbose|fresh|clean-first|parallel))$/, values: /^(?:-[SBjG]|--(?:build|target|config|preset))$/ }),
  xcodebuild: args => tool({ flags: /^-(?:quiet|verbose|json|allTargets|alltargets|hideShellScriptEnvironment|retry-tests-on-failure|parallelizeTargets|(?:only|skip)-testing:[\w /().-]+)$/, anywhere: /^-(?:derivedDataPath|resultBundlePath|archivePath|destination|clonedSourcePackagesDirPath)$/,
    values: /^-(?:project|workspace|scheme|configuration|sdk|target|arch|only-testing|skip-testing|testPlan|jobs|enableCodeCoverage|parallel-testing-enabled|parallel-testing-worker-count|maximum-parallel-testing-workers|destination-timeout)$/, names: text => /^(?:build|test|analyze|archive|build-for-testing|test-without-building|docbuild|clean)$/.test(text) || buildSetting.test(text) })(args),
  cargo: after("build b test t check c run r clippy fmt bench doc tree metadata", tool({ flags: /^(?:-(?:r|q|v+|j\d+)|--(?:release|all|workspace|lib|bins|tests|benches|examples|doc|no-run|no-fail-fast|all-targets|all-features|no-default-features|offline|locked|frozen|quiet|verbose|open|no-deps|check|keep-going|jobs=\d+|features=[\w,/-]+|profile=\w+))$/, values: /^(?:-[pjF]|--(?:package|features|bin|test|example|bench|profile|exclude|jobs))$/ })),
  go: args => { const verb = args[0]?.text, more = tool({ flags: /^-(?:v|race|short|cover|x|a|n|json|failfast|trimpath|(?:count|parallel|cpu)=[\d,]+|(?:run|bench|timeout|tags|skip)=[^/]*|coverprofile=[\w./-]+)$/, values: /^-(?:run|bench|count|timeout|tags|parallel|cpu|coverprofile|o|p|skip)$/, names: (text, index) => within(text) && (verb !== "run" || index > 0 || /^\.(?:\/[\w./-]*)?$|^[\w./-]+\.go$/.test(text)) });
    return first("build test vet run fmt mod generate")(args) && more(args.slice(1)); },
  swift: args => first("build test run package")(args) && (args[0]!.text !== "package" || first("describe resolve show-dependencies dump-package clean")(args.slice(1))) && tool({ flags: /^(?:-v|--(?:parallel|verbose|quiet|skip-build|show-bin-path|enable-code-coverage))$/, values: /^(?:-[cj]|--(?:configuration|filter|skip|product|target|num-workers|jobs|type))$/ })(args.slice(1)),
  npm: args => args[0]?.text === "init" ? args.slice(1).every(word => /^(?:-y|--yes)$/.test(word.text)) : scripts("test t start build pack")(args), pnpm: scripts("test t start build pack", "dev lint typecheck format check"), yarn: scripts("test start build pack", "dev lint typecheck format check"),
  playwright: after("test", tool({ flags: /^--(?:headed|ui|debug|list|last-failed|update-snapshots|fully-parallel|reporter=(?:list|line|dot|json|html|junit)|workers=[\d%]+|project=[\w -]+|retries=\d+)$/, values: /^(?:-g|-j|--(?:grep|grep-invert|project|workers|retries|timeout))$/ })),
  gradle: tool({ flags: /^(?:-q|-x|--(?:info|quiet|stacktrace|no-daemon|offline|parallel|continue|rerun-tasks|console=\w+))$/, values: /^(?:-x|--tests)$/, names: text => /^:?[\w:-]+$/.test(text) && !beyond(text) }), mypy: tool({ flags: /^--(?:strict|ignore-missing-imports|pretty|show-error-codes|no-error-summary)$/ }), pyright: tool({ flags: /^--(?:outputjson|stats|watch|verbose|warnings)$/ }), xcodegen: after("generate dump", tool({ flags: /^(?:-q|--(?:quiet|use-cache))$/, values: /^(?:-[sp]|--(?:spec|project))$/ })),
  source: args => args.length === 1 && args[0]!.sure && within(args[0]!.text) && /(?:^|\/)bin\/activate(?:\.fish)?$/.test(args[0]!.text), nvm: first("use deactivate"), conda: first("activate deactivate"), ffmpeg: args => sure(args) && none(/^-y$|:\/\//)(args),
  gh: args => { const [noun, verb] = texts(args); return sure(args) && /^(?:repo clone|pr checkout|run download|release download)$/.test(`${noun} ${verb}`) && none(/^(?:-D|--dir|--clobber|-O|--output|-f|--force|--)$/)(args); },
  bun: args => args[0]?.text === "build" ? tool({ flags: /^--(?:minify|sourcemap(?:=\w+)?|target=\w+|format=\w+|watch|splitting|production)$/, values: /^--(?:outdir|outfile|target|format)$/ })(args.slice(1)) : args[0]?.text === "test" ? tool({ flags: /^(?:-u|--(?:watch|bail(?:=\d+)?|coverage|only|todo|update-snapshots|timeout=\d+))$/, values: /^(?:-t|--(?:test-name-pattern|timeout))$/ })(args.slice(1)) : args[0]?.text === "run" && !/[/]|\.\w{1,4}$/.test(args[1]?.text ?? "/") && scripts("")(args),
  pytest: pythonTests, unittest: tool({ flags: /^(?:-[vqfbc]+|--(?:verbose|quiet|failfast|buffer|locals))$/, values: /^(?:-[kpst]|--(?:start-directory|pattern|top-level-directory))$/ }), venv: tool({ flags: /^--(?:system-site-packages|upgrade-deps|without-pip)$/, anywhere: /^--prompt$/, names: anyName }),
  jest, vitest: tool({ flags: /^(?:-[u]|--(?:watch|run|ui|globals|coverage|changed|typecheck|passWithNoTests|silent|no-color|update|bail=\d+|reporter=\w+|pool=\w+|shard=[\d/]+|testTimeout=\d+))$/, values: /^(?:-t|--(?:testNamePattern|project|shard|testTimeout))$/ }),
  eslint: tool({ flags: /^--(?:fix|cache|quiet|color|no-color|no-error-on-unmatched-pattern|report-unused-disable-directives|max-warnings=\d+|ext=[\w.,]+|format=(?:stylish|json|compact|unix))$/, values: /^--(?:ext|max-warnings)$/ }), prettier: tool({ flags: /^(?:-[wclu]|--(?:write|check|list-different|cache|no-config|ignore-unknown|single-quote|no-semi|no-error-on-unmatched-pattern|(?:log-level|tab-width|print-width|parser)=\w+))$/, values: /^--(?:log-level|parser|tab-width|print-width)$/ }),
  tsc: tool({ flags: /^(?:-[bwv]|--(?:noEmit|watch|build|strict|skipLibCheck|pretty|incremental|listFiles|diagnostics|extendedDiagnostics|showConfig|emitDeclarationOnly|declaration|force|dry|verbose|noEmitOnError))$/, values: /^(?:-[ptm]|--(?:project|outDir|target|module|lib|jsx|moduleResolution))$/ }),
  ruff: after("check format", tool({ flags: /^(?:-q|--(?:fix|diff|check|watch|no-cache|statistics|quiet|preview|(?:select|ignore)=[\w,]+))$/, values: /^--(?:select|ignore|line-length|target-version|output-format)$/ })), black: tool({ flags: /^(?:-[qvS]|--(?:check|diff|quiet|verbose|preview|fast|safe|skip-string-normalization|line-length=\d+))$/, values: /^(?:-[lt]|--(?:line-length|target-version))$/ }),
  node: args => args.some(word => word.text === "--test") && tool({ flags: /^--(?:test|watch|enable-source-maps|experimental-test-coverage|test-(?:only|force-exit|update-snapshots)|test-reporter=(?:spec|tap|dot|junit|lcov)|test-(?:concurrency|timeout)=\d+|test-(?:name|skip)-pattern=[^`]*)$/, values: /^--test-(?:name|skip)-pattern$/ })(args),
  xcrun: args => plain(args) && args[0]?.text === "simctl" && /^(?:boot|bootstatus|shutdown|launch|terminate|install|openurl|io|create|clone|ui|push|addmedia|privacy|status_bar)$/.test(args[1]?.text ?? ""),
  docker: args => { const [verb = "", next = ""] = texts(args), names = (text: string) => /^[\w./:@-]+$/.test(text) && !text.startsWith("-");
    return verb === "build" ? tool({ flags: /^(?:-q|--(?:pull|no-cache|quiet|rm|load|progress=\w+|platform=[\w/,]+|target=[\w-]+|tag=[\w./:-]+|build-arg=\w+=[\w.-]+))$/, values: /^(?:-[tf]|--(?:tag|file|target|platform|progress))$/ })(args.slice(1)) : /^(?:start|pull|tag)$/.test(verb) ? sure(args) && args.slice(1).every(word => names(word.text))
      : verb === "compose" && tool({ flags: /^(?:-d|--(?:build|detach|wait|force-recreate|no-deps|quiet-pull|pull=\w+))$/, values: /^(?:-[fp]|--(?:file|profile|project-name))$/ })(args.slice(1)) && args.slice(1).some(word => /^(?:up|build|pull|start)$/.test(word.text)) && !args.some(word => /^(?:run|exec|down|rm|kill|stop|cp|push)$/.test(word.text)) && !!next; },
} satisfies Record<string, (args: Args) => boolean>));

/** What stands before one of these on its line reaches it: only names that decide nothing about what it runs. */
export const mildSetting = /^(?:NODE_ENV|CI|DEBUG|VERBOSE|FORCE_COLOR|NO_COLOR|COLUMNS|LINES|PORT|HOST|TZ|LANG|LC_\w+|TERM|LOG_LEVEL|RUST_BACKTRACE|RUST_LOG|(?:VITE|NEXT_PUBLIC|REACT_APP)_\w+)$/;
/** And these reach it from anywhere earlier on the line. */
export const strongSetting = /^(?:CC|CXX|CPP|LD|AR|AS|FC|SDKROOT|TOOLCHAINS|DEVELOPER_DIR|(?:CARGO|RUSTC?|GO|CGO|MAKE|CMAKE|NPM|YARN|PNPM|BUN|NODE|PYTEST|JEST|VITEST|ESLINT|SWIFT|XC|DOCKER|COMPOSE|GIT|CURL|WGET|TAR|ZIP|GZIP|RSYNC)\w*|\w*(?:FLAGS|WRAPPER|COMPILER|SHELL|EXEC|PROGRAM|PRELOAD|OPTIONS|OPTS|HOME|CONFIG\w*|COMMAND|LAUNCHER))$/i;
/** What is put here runs by itself later, decides how the system behaves, or runs instead of the real command of that name. */
export const lasting = /(?:^|\/)\.(?:zshrc|zprofile|zshenv|zlogin|zlogout|bashrc|bash_profile|profile|bash_login|config\/fish\/.*|gitconfig|config\/git\/.*|curlrc|wgetrc|vimrc|inputrc|tmux\.conf|hushlogin)$|(?:^|\/)Library\/(?:LaunchAgents|LaunchDaemons|Preferences|StartupItems|Services|Scripts|QuickLook|Extensions)(?:\/|$)|(?:^|\/)\.(?:git\/hooks|git\/config|ssh)(?:\/|$)|^\/(?:etc|private\/etc|System|Library|usr|bin|sbin|opt\/homebrew)(?:\/|$)|^~\/(?:\.(?:local|bun|cargo|deno|volta|npm-global|rbenv|pyenv)(?:\/(?:bin|shims)(?:\/|$)|\/?$)|(?:bin|shims)(?:\/|$))|^~\/go\/bin(?:\/|$)/;
/** Nothing runs these: a log, a note, a picture. */
export const inert = /^\/dev\/|(?<!CMakeLists|requirements)\.txt$|\.(?:log|out|err|md|csv|tsv|pdf|png|jpe?g|gif|webp|heic|mov|mp4|mp3|wav|m4a|html?|dmg|zip|tgz|gz|xz)$/i;
/** They run code that stands in the project they are used in. */
export const runsProject = list("make ninja cmake xcodebuild xcodegen cargo go swift npm pnpm yarn bun pytest unittest jest vitest playwright eslint prettier mypy docker node deno gradle source");
export const putsFiles = list("cp mv ln tee curl wget tar unzip gunzip rsync sed patch");
/** What these do is decided by names in the environment too. */
export const setsMatter = list("make ninja cmake xcodebuild cargo go swift npm pnpm yarn bun pytest unittest jest vitest eslint prettier playwright tsc ruff black mypy pyright xcodegen gradle node docker git curl wget tar zip gzip rsync");
