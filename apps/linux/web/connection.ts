/** Decision 0064: one connection status for the whole app shell. Every sign of the Host (its event stream, a ping, a request, the Mac's own sleep notice, the
 * native app's probe) feeds this one model, and the page shows only what it says: nothing during a short drop, "reconnecting" after 4 s, then one cause. */

export type Phase = "connected" | "waiting" | "reconnecting" | "unreachable" | "back";
/** Why the Host can't be reached, in the words the person can act on. */
export type Cause = "offline" | "tailnet" | "asleep" | "closed" | "refused" | "unknown";
/** What the iPhone or Mac app's probe found (decision 0064, `probe()`), or a browser's own health check ("quick": failed at once; "timeout": no answer). */
export type ProbeKind = "ok" | "offline" | "tailnet" | "refused" | "timeout" | "address" | "identity" | "quick";
export type SleepReason = "lid" | "idle" | "user" | "battery";
export type Power = { sleeping: boolean; since: string; reason?: SleepReason; onPower?: boolean; lastSleep?: { from: string; to: string; reason?: SleepReason } };
export type Interruption = { from: number; to: number; cause: Cause; reason?: SleepReason };
export type Snapshot = {
  phase: Phase; cause: Cause | null; since: number | null; lastContact: number | null; probe: ProbeKind | null; power: Power | null;
  closing: boolean; lastError: string | null; interruption: Interruption | null;
};
export type Clock = { now(): number; later(run: () => void, ms: number): unknown; cancel(handle: unknown): void; online(): boolean };

/** Quiet for this long before saying anything; then "reconnecting" until a cause is named. */
export const graceMs = 4_000, causeMs = 10_000, backMs = 2_000;
/** A stream that has said nothing (not even its 20 s ping) for this long is treated as gone. */
export const silenceMs = 50_000;

export class ConnectionMonitor {
  private phase: Phase = "connected";
  private since: number | null = null;
  private lastContact: number | null = null;
  private probe: ProbeKind | null = null;
  private power: Power | null = null;
  private closing = false;
  private lastError: string | null = null;
  private interruption: Interruption | null = null;
  /** When the sleep notice arrived, by this device's clock (the Host's clock may differ). */
  private sleepNoticeAt: number | null = null;
  private timers: unknown[] = [];
  private readonly listeners = new Set<(snapshot: Snapshot) => void>();

  private readonly clock: Clock;
  constructor(clock: Clock) { this.clock = clock; }

  snapshot(): Snapshot {
    return { phase: this.phase, cause: this.phase === "unreachable" ? this.cause() : null, since: this.since, lastContact: this.lastContact, probe: this.probe,
      power: this.power, closing: this.closing, lastError: this.lastError, interruption: this.interruption };
  }
  /** True while the Host can't be relied on: the page says so, queues messages and keeps network failures quiet. */
  get away() { return this.phase === "reconnecting" || this.phase === "unreachable"; }
  /** True from the first sign of trouble, including the quiet first seconds. */
  get troubled() { return this.phase !== "connected" && this.phase !== "back"; }

  subscribe(listener: (snapshot: Snapshot) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  /** A fresh start (this device was signed out): connected, with nothing remembered of an earlier Host. */
  reset() {
    this.clear();
    this.phase = "connected";
    this.since = this.lastContact = this.sleepNoticeAt = null;
    this.probe = this.power = this.lastError = this.interruption = null;
    this.closing = false;
    this.emit();
  }

  /** The stream is open again, or the Host answered. */
  found() {
    const troubled = this.troubled, quiet = this.phase === "waiting";
    // The interruption is recorded with its cause before what named it is cleared.
    if (troubled && !quiet && this.since !== null) {
      const cause = this.cause(), reason = cause === "asleep" ? this.power?.reason : undefined;
      this.interruption = { from: this.since, to: this.clock.now(), cause, ...reason ? { reason } : {} };
    }
    this.heard();
    this.closing = false;
    this.probe = null;
    this.lastError = null;
    if (this.power?.sleeping) this.power = { ...this.power, sleeping: false };
    if (!troubled) return;
    this.clear();
    if (quiet) { this.set("connected"); return; }
    this.set("back");
    this.timers.push(this.clock.later(() => { if (this.phase === "back") this.set("connected"); }, backMs));
  }

  /** Any sign the stream is alive (an event or its ping). A Mac still talking well after saying it would sleep didn't (its sleep was cancelled). */
  heard() {
    this.lastContact = this.clock.now();
    if (this.power?.sleeping && this.sleepNoticeAt !== null && this.lastContact - this.sleepNoticeAt > 15_000) { this.power = { ...this.power, sleeping: false }; this.sleepNoticeAt = null; }
  }

  /** The stream failed, a request couldn't reach the Host, or the stream went quiet. */
  lost(error?: string) {
    if (error) this.lastError = error;
    if (this.troubled) { this.decideNow(); return; }
    this.clear();
    this.since = this.clock.now();
    // One update: "waiting", or at once the cause when it's certain (decideNow says which).
    this.phase = "waiting";
    this.timers.push(this.clock.later(() => { if (this.phase === "waiting") this.set("reconnecting"); }, graceMs));
    this.timers.push(this.clock.later(() => { if (this.phase === "waiting" || this.phase === "reconnecting") this.set("unreachable"); }, causeMs));
    this.decideNow();
  }

  /** Decision 0081: the page opened from this device's copy because the Host couldn't be reached at launch, so that's certain at once; checks then name why. */
  startedAway() {
    if (this.troubled) return;
    this.clear();
    this.since = this.clock.now();
    this.set("unreachable");
  }

  /** The Host's own word: the Mac is going to sleep or is awake again, or OpenOx is closing. */
  hostEvent(event: { power?: Power | null; closing?: boolean }) {
    if (event.power !== undefined) { this.power = event.power; this.sleepNoticeAt = event.power?.sleeping ? this.clock.now() : null; }
    if (event.closing) this.closing = true;
    if (this.troubled) this.decideNow();
    else this.emit();
  }

  /** A probe's or health check's finding; "ok" means the Host answered. */
  probed(kind: ProbeKind) {
    if (kind === "ok") { this.found(); return; }
    this.probe = kind;
    if (this.troubled) this.decideNow();
  }

  /** The device itself went offline or online. */
  network(online: boolean) {
    if (!online) this.lost("offline");
    else if (this.troubled) this.decideNow();
  }

  /** A quiet stream counts as gone. */
  watch() {
    if (this.phase === "connected" && this.lastContact !== null && this.clock.now() - this.lastContact > silenceMs) this.lost("silent");
  }

  /** The cause once the Host can't be reached; the Mac's own notice and the device's own state beat guesses from failures. */
  cause(): Cause {
    if (!this.clock.online() || this.probe === "offline") return "offline";
    if (this.power?.sleeping) return "asleep";
    if (this.closing) return "closed";
    if (this.probe === "tailnet") return "tailnet";
    if (this.probe === "refused") return "refused";
    return "unknown";
  }

  /** A certain cause doesn't wait for the grace period. */
  private decideNow() {
    const certain = !this.clock.online() || this.probe === "offline" || this.power?.sleeping === true || this.closing || this.probe === "tailnet" || this.probe === "refused";
    if (certain && (this.phase === "waiting" || this.phase === "reconnecting")) { this.set("unreachable"); return; }
    this.emit();
  }

  private set(phase: Phase) {
    if (phase === "connected") this.since = null;
    this.phase = phase;
    this.emit();
  }
  private clear() { for (const timer of this.timers) this.clock.cancel(timer); this.timers = []; }
  /** Only a change is news: a stream that keeps retrying while the Host is away doesn't redraw the page each time. */
  private emitted = "";
  private emit() {
    const snapshot = this.snapshot(), key = JSON.stringify({ ...snapshot, lastContact: null });
    if (key === this.emitted) return;
    this.emitted = key;
    for (const listener of this.listeners) listener(snapshot);
  }
}

/** C10: a change asked for while the Host is away fails at once instead of waiting on a computer that isn't there; the app says so once. */
export class HostAwayError extends Error {
  constructor() { super("The Host can't be reached right now."); this.name = "HostAwayError"; }
}

/** Decision 0081: in an offline start, a read this device never made. Like a request the Host didn't answer, it's the connection's to report. */
export class NotCopiedError extends Error {
  constructor() { super("Not in this device's copy."); this.name = "NotCopiedError"; }
}

/** Errors that mean the request never reached the Host, or the Host couldn't answer: they're the connection's to report, not a toast's. */
const networkText = /^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|The network connection was lost\.?|The Internet connection appears to be offline\.?|Fetch is aborted|The operation was aborted\.?|The operation timed out\.?|signal timed out|The request timed out\.?|A server with the specified hostname could not be found\.?|Could not connect to the server\.?)$/i;
export function isNetworkError(error: unknown) {
  if (error instanceof HostAwayError || error instanceof NotCopiedError) return true;
  if (error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
  const status = typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : undefined;
  if (status === 502 || status === 503 || status === 504) return true;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (error instanceof TypeError && status === undefined) return true;
  return networkText.test(message.trim());
}
