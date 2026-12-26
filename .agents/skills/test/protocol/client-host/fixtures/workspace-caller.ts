import { expect } from "bun:test";
import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";

export async function workspaceCaller(work: string, name: "workspace-client" | "workspace-rules" | "workspace-content" | "workspace-saved" |
  "workspace-live-talk" | "workspace-watch-talk" | "workspace-identity" | "workspace-guide" | "workspace-models" | "workspace-updates" | "workspace-playback" |
  "workspace-chat-updates" | "workspace-delivery" | "workspace-discovery" | "workspace-goals" | "workspace-side-chats" | "workspace-approvals" | "workspace-services" | "workspace-reading" | "workspace-task-text" | "workspace-screen") {
  const executable = join(work, "client");
  const sources = ["HostRecord", "HostStore", "Log", "HostConnection", "ComputerAPI", "WorkspaceClient", "WorkspaceAccess", "WorkspaceCollections",
    "WorkspaceContent", "WorkspaceMessages", "WorkspaceModels", "WorkspaceEdits", "WorkspaceGoals", "WorkspaceScreenClient", "WorkspaceAgentIdentity", "WorkspaceUpdates",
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
