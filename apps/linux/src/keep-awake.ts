/** Decision 0101: the system's own tool that asks macOS not to sleep from idleness, or the one a test names; another system has none. */
export const caffeinateCommand = (platform: string, override: string | undefined) => override || (platform === "darwin" ? "/usr/bin/caffeinate" : undefined);

/** A hold on the Mac's sleep: the tool runs as long as it is held and goes with the Host's process if the Host ends. */
export interface Hold { ended: boolean; stop(): Promise<void> }

export function holdAwake(command: string, pid: number): Hold {
  const child = Bun.spawn([command, "-i", "-w", String(pid)], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const hold: Hold = {
    ended: false,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await child.exited;
    },
  };
  void child.exited.then(() => { hold.ended = true; });
  return hold;
}
