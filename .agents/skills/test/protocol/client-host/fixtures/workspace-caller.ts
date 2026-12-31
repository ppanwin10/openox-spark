import { expect } from "bun:test";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";

export async function workspaceCaller(work: string, name: "workspace-client" | "workspace-rules" | "workspace-content" | "workspace-saved" |
  "workspace-live-talk" | "workspace-watch-talk" | "workspace-identity" | "workspace-guide" | "workspace-models" | "workspace-updates" | "workspace-playback" |
  "workspace-chat-updates" | "workspace-delivery" | "workspace-discovery" | "workspace-goals" | "workspace-side-chats" | "workspace-approvals" | "workspace-services" | "workspace-reading" | "workspace-task-text" | "workspace-screen") {
  const executable = join(work, "client");
  const sources = ["HostRecord", "HostStore", "Log", "HostConnection", "ComputerAPI", "WorkspaceClient", "WorkspaceAccess", "WorkspaceCollections",
    "WorkspaceContent", "WorkspaceMessages", "WorkspaceNoteWords", "WorkspaceReviews", "WorkspaceCardData", "WorkspaceWords", "WorkspacePageWords", "WorkspaceModels", "WorkspaceEdits", "WorkspaceGoals", "WorkspaceScreenClient", "WorkspaceAgentIdentity", "WorkspaceUpdates",
    "WorkspaceChatServices", "WorkspaceStrings"]
    .map(name => join(ROOT, `apps/native/Shared/${name}.swift`));
  if (name === "workspace-playback" || name === "workspace-reading") sources.push(join(ROOT, "apps/native/Shared/WorkspaceMedia.swift"));
  if (name === "workspace-live-talk" || name === "workspace-watch-talk")
    sources.push(join(ROOT, "apps/native/Shared/WorkspaceConversation.swift"), join(import.meta.dir, "workspace-conversation-audio.swift"));
  const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor",
    "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`, "-module-cache-path", join(work, "modules"),
    ...sources, join(import.meta.dir, `${name}.swift`), "-o", executable], { stderr: "inherit" });
  expect(await compile.exited).toBe(0);
  return executable;
}

/** The Mac app's own windows and views, mounted by a program out of sight. */
export async function macWorkspaceCaller(work: string, name: "workspace-main" | "workspace-selection" | "workspace-interruption" | "workspace-unseen" | "workspace-opening" | "workspace-tasks" | "workspace-card" | "workspace-steps" | "workspace-feel" | "workspace-tabs" | "workspace-only" | "portable-images") {
  const build = async (...args: string[]) => {
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor",
      "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`, "-module-cache-path", join(work, "modules"),
      "-parse-as-library", ...args], { cwd: work, stderr: "inherit" });
    expect(await compile.exited).toBe(0);
  };
  const sources: string[] = [];
  for (const directory of ["Shared", "macOS"]) {
    const base = join(ROOT, "apps/native", directory);
    for (const file of await readdir(base)) if (file.endsWith(".swift")) sources.push(join(base, file));
  }
  // Only a debug build takes the storage that goes with the program.
  await build(...(["workspace-main", "workspace-opening", "workspace-tasks", "workspace-card", "workspace-steps", "workspace-feel", "workspace-tabs", "workspace-only"].includes(name) ? ["-D", "DEBUG"] : []), "-D", "OX_NATIVE_WORKSPACE", "-enable-testing", "-module-name", "WorkspaceApp",
    "-emit-module", "-emit-library", "-whole-module-optimization", ...sources, "-o", join(work, "libWorkspaceApp.dylib"));
  // Beside the program, as in the app: its words in the other language.
  const words = Bun.spawn(["xcrun", "xcstringstool", "compile", join(ROOT, "apps/native/Shared/Localizable.xcstrings"), "--output-directory", work], { stderr: "inherit" });
  expect(await words.exited).toBe(0);
  const info = join(work, "Info.plist");
  const hostSwitch = name === "workspace-selection" ? "<key>OXNativeHostSwitch</key><string>YES</string><key>OXNativeDiscovery</key><string>YES</string>" : "";
  const recovery = ["workspace-interruption", "workspace-unseen", "workspace-opening"].includes(name) ? "<key>OXPhoneRecovery</key><string>YES</string>" : "";
  // Decision 0313: one window. The others are from when there were two, or show the page as it opens on the iPhone and with older Hosts.
  const only = ["workspace-only", "workspace-tasks", "workspace-card", "workspace-steps", "workspace-feel"].includes(name) ? "<key>OXMacNativeOnly</key><string>YES</string>" : "";
  const pages = name === "workspace-only" ? ["Discovery", "Goals", "RichContent", "FilePlayback"].map(option => `<key>OXNative${option}</key><string>YES</string>`).join("") : "";
  await writeFile(info, `<plist version="1.0"><dict><key>OXNativeWorkspace</key><string>YES</string>
    <key>OXMacWorkspaceChrome</key><string>YES</string><key>OXMacNativeMain</key><string>YES</string>${hostSwitch}${recovery}${only}${pages}</dict></plist>`);
  const app = join(work, name === "workspace-main" ? "workspace" : `selection-${crypto.randomUUID()}`);
  await build("-I", work, "-L", work, "-lWorkspaceApp", "-Xlinker", "-rpath", "-Xlinker", work,
    "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", info,
    join(import.meta.dir, `${name}.swift`), join(import.meta.dir, "workspace-quiet.swift"), "-o", app);
  return app;
}
