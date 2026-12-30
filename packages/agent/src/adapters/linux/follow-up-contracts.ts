import { Type } from "typebox";

const strict = { additionalProperties: false };
const purpose = Type.String({ minLength: 1, maxLength: 80, description: "Short (<10 words) description shown to the user as the step label." });
const id = Type.String({ minLength: 1, maxLength: 64 });
export const lookWhereNote = "The one place where it can be seen: app (with named), page or other. Ox reads an app's window or tab itself at each look, also behind the user's work, and never takes another one for it.";
/** Decision 0300: the one place each look is aimed at, and what is known of it. */
export const lookWhere = Type.Object({
  app: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "An app on the computer, by its name or bundle ID, such as Terminal or GitHub Copilot." })),
  named: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "With app: a few words that tell the right place there from the others, copied exactly: from the title of its window or tab, or the name of the session or chat in it. Leave out what changes, such as what it is doing now." })),
  page: Type.Optional(Type.String({ minLength: 8, maxLength: 2_000, description: "A page's address on the web." })),
  other: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: "Anything else: a file or folder, one of Ox's lists, a connected service." })),
}, { ...strict, description: lookWhereNote });
const seenText = { sees: Type.Optional(Type.String({ description: "The window or tab Ox found and will look at." })),
  cannotSee: Type.Optional(Type.String({ description: "Why Ox can't see it at the moment and what would help. Tell the user in a sentence if they count on it." })),
  whileLocked: Type.Optional(Type.String({ description: "How Ox looks while the Mac is locked." })) };
export const lookResults = Type.Union([Type.Literal("met"), Type.Literal("not_met"), Type.Literal("unknown")], { description: "What the last look came to. unknown: nobody could see it, so don't say that it isn't done." });
const followUp = Type.Object({
  id: Type.String(), name: Type.String(), lookFor: Type.String(), state: Type.Union([Type.Literal("watching"), Type.Literal("ended")]),
  every: Type.Integer({ description: "Seconds between looks." }), startedAt: Type.String(), until: Type.String(),
  lastLookAt: Type.Optional(Type.String()), result: Type.Optional(lookResults), found: Type.Optional(Type.String({ description: "What was seen last." })), ...seenText, ended: Type.Optional(Type.String()),
}, strict);

/** Decision 0296: what the agent keeps an eye on by itself. It isn't a task of the user's: it asks nothing, shows nothing and ends by itself. */
export const followUpContracts = {
  "ox.followUp.start": {
    description: "Keep an eye on something by yourself after this reply: `await ox.followUp.start({ purpose, name, where, lookFor, then, every?, firstAt?, until?, promised?, asked? })`. "
      + "Use it on your own judgment for what comes out of the work in this chat: another agent's or a build's progress, a download, an order or a page that will change. "
      + "It isn't a task the user set up, so it isn't in their list, shows no card and asks for nothing. For what the user asks for in so many words (a reminder, something every day, watching a price) use ox.schedule.create. "
      + "Each look only reads: apps' windows in the background, pages, files and lists. It never sends, buys, deletes or types a password, and while the user is at the computer it leaves the mouse, keys and front app alone. "
      + "When what you look for happens, Ox does `then` in this chat; when it turns out the user needn't hear about it, it ends without a word. It ends by itself after 24 hours, or at `until`. "
      + "Ox looks once right away: if the place isn't there, nothing starts and you're told what is there. While it can't be seen, Ox tries again by itself and tells the user once if that lasts.",
    inputSchema: Type.Object({
      purpose,
      name: Type.String({ minLength: 1, maxLength: 200, description: "What it's about, in the user's language." }),
      where: lookWhere,
      lookFor: Type.String({ minLength: 1, maxLength: 4_000, description: "What must be true there, so that someone who sees only that place can tell. For another agent's work say which work, and that it has finished, asks something or has gone on to something else." }),
      then: Type.String({ minLength: 1, maxLength: 8_000, description: "What to do in this chat then: usually what to tell the user, in one or two sentences. Self-contained." }),
      every: Type.Optional(Type.Integer({ minimum: 60, maximum: 86_400, description: "Seconds between looks (default 300). After a day it looks at most hourly." })),
      firstAt: Type.Optional(Type.String({ maxLength: 40, description: "ISO 8601 time of the first look, when nothing can have changed before it." })),
      until: Type.Optional(Type.String({ maxLength: 40, description: "ISO 8601 time to give up, within 30 days." })),
      promised: Type.Optional(Type.Boolean({ description: "True if the user counts on hearing back about it: they're then told also when it didn't happen in time. False only if they don't know that you follow it: then they aren't told either when it can't be seen." })),
      asked: Type.Optional(Type.Object({
        app: Type.String({ minLength: 1, maxLength: 200, description: "The app, named as computer use names it (for example Terminal)." }),
        text: Type.String({ minLength: 1, maxLength: 4_000, description: "The exact text to type, one line, copied from the user's message and written the same in then." }),
        key: Type.String({ minLength: 1, maxLength: 100, description: "The key that sends it, such as Enter." }),
      }, { ...strict, description: "Only when the user's own message asked for this last step and gave its words: it then runs without a card, once nobody is using the computer. A line you wrote yourself can't be sent from here: if they told you to send it, use ox.schedule.create; otherwise leave asked out and say what is ready." })),
    }, strict),
    outputSchema: followUp,
  },
  "ox.followUp.list": {
    description: "List what you keep an eye on by yourself, with what the last look found: `await ox.followUp.list({ purpose })`. Check it before you answer whether something you follow is done. Pass includeEnded true for the ones that ended.",
    inputSchema: Type.Object({ purpose, includeEnded: Type.Optional(Type.Boolean()) }, strict),
    outputSchema: Type.Array(followUp),
  },
  "ox.followUp.stop": {
    description: "Stop keeping an eye on something: `await ox.followUp.stop({ purpose, id })`. Do it as soon as it no longer matters: the user dealt with it, or you start another for the same thing.",
    inputSchema: Type.Object({ purpose, id }, strict),
    outputSchema: Type.Object({ id: Type.String(), stopped: Type.Boolean() }, strict),
  },
  "ox.followUp.finish": {
    description: "End this look's follow-up. tell true: it happened and the user needs to know, or a step waits for it; Ox then does the last step in their chat. tell false: it's over and there is nothing they need to hear, because they've seen it, dealt with it or it no longer matters.",
    inputSchema: Type.Object({ purpose, tell: Type.Boolean(), found: Type.String({ minLength: 1, maxLength: 500, description: "One sentence on what you saw in this look, in the user's language. If their chat can't do the last step, they get this sentence as it is." }) }, strict),
    outputSchema: Type.Object({ id: Type.String(), ended: Type.Boolean() }, strict),
  },
} as const;
export const followUpFunctions = ["ox.followUp.start", "ox.followUp.list", "ox.followUp.stop", "ox.followUp.finish"] as const;
