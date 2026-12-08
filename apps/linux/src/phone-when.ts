// Decision 0082 (12b): when a reminder is for, read from the person's own words (English and Chinese) with today's date in the phone's time zone.
// Apple's model only says that a message asks for a reminder; the time is worked out here, and the card shows it before anything is set.
import { localInstant, validTimeZone, wall } from "./vm/schedules-recurrence";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
type Part = "morning" | "noon" | "afternoon" | "evening" | "tonight" | "early";
type Found = {
  relative?: number;
  days?: number;
  keepClock?: boolean;
  today?: boolean;
  /** Explicit: said as the time ("on Monday", "next Friday", 下周五, "on Dec 11"), not as what the reminder is about ("Friday's dinner", 周五的会议). */
  weekday?: { day: number; next: boolean; explicit: boolean };
  date?: { month: number; day: number; explicit: boolean };
  /** Late: said with tonight or 晚上 right next to it ("tonight at 1", 今晚一点), so 1 to 4 is after midnight. */
  time?: { hour: number; minute: number; period?: "am" | "pm"; zero?: boolean; late?: boolean };
  part?: Part;
};

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const englishNumbers: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const chineseDigits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const cn = "零〇一二两三四五六七八九十";

/** Digits, or Chinese numerals up to 99 (两 is 2, 十 10, 二十五 25). */
function number(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  const tens = text.indexOf("十");
  if (tens < 0) return text.length === 1 ? chineseDigits[text] : undefined;
  const high = tens === 0 ? 1 : chineseDigits[text.slice(0, tens)];
  const low = tens === text.length - 1 ? 0 : chineseDigits[text.slice(tens + 1)];
  return high === undefined || low === undefined || text.length > 3 ? undefined : high * 10 + low;
}

/** What the words say about when, and the words left once those phrases are taken out. */
function read(source: string): { found: Found; rest: string } | undefined {
  let text = source.toLowerCase().replace(/[，。！？、]/g, " ");
  const said = text, found: Found = {};
  // Each phrase is taken once: what's matched is blanked so a later pattern can't read it again. A match its reader turns down is passed over whole, and
  // the search goes on after it ("买一点水果，三点" is at three; 25点 has no hour inside it).
  const take = (pattern: RegExp, use: (match: RegExpExecArray) => boolean | void) => {
    const search = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
    for (let match = search.exec(text); match; match = search.exec(text)) {
      if (use(match) === false) { search.lastIndex = Math.max(search.lastIndex, match.index + 1); continue; }
      text = text.slice(0, match.index) + " ".repeat(match[0].length) + text.slice(match.index + match[0].length);
      return;
    }
  };
  const span = (amount: number, unit: string) => {
    if (/^(minute|min|分)/.test(unit)) found.relative = amount * minute;
    else if (/^(hour|hr|小时|钟头)/.test(unit)) found.relative = amount * hour;
    else { found.days = amount * (/^(week|周|星期|礼拜)/.test(unit) ? 7 : 1); found.keepClock = true; }
  };

  // In a while.
  take(/\bin\s+half\s+an?\s+hour\b/, () => { found.relative = 30 * minute; });
  take(/\bin\s+(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a couple of)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)\b/, match => {
    const amount = match[1] === "a couple of" ? 2 : englishNumbers[match[1]!] ?? Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) return false;
    span(amount, match[2]!);
  });
  take(new RegExp(`(\\d+|[${cn}]+)\\s*个半\\s*(?:小时|钟头)\\s*(?:后|以后|之后)`), match => {
    const amount = number(match[1]!);
    if (amount === undefined) return false;
    found.relative = amount * hour + 30 * minute;
  });
  take(/半\s*(?:个)?\s*(?:小时|钟头)\s*(?:后|以后|之后)/, () => { found.relative = 30 * minute; });
  take(new RegExp(`(\\d+|[${cn}]+)\\s*(?:个)?\\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)\\s*(?:后|以后|之后)`), match => {
    const amount = number(match[1]!);
    if (amount === undefined || amount <= 0) return false;
    span(amount, match[2]!);
  });

  // The day.
  take(/\bthe\s+day\s+after\s+tomorrow\b|\bday\s+after\s+tomorrow\b/, () => { found.days = 2; });
  take(/\btomorrow\b/, () => { found.days = 1; });
  take(/\btonight\b/, () => { found.today = true; found.part = "tonight"; });
  take(/\btoday\b/, () => { found.today = true; });
  take(/大后天/, () => { found.days = 3; });
  take(/(?<![以之然])后天/, () => { found.days = 2; });
  take(/明早|明天早上|明天早晨|明天上午/, () => { found.days = 1; found.part = "morning"; });
  take(/明晚|明天晚上/, () => { found.days = 1; found.part = "evening"; });
  take(/明天|明日/, () => { found.days = 1; });
  take(/今晚|今夜|今天晚上/, () => { found.today = true; found.part = "tonight"; });
  take(/今天|今日/, () => { found.today = true; });
  take(/\b(this|next|on)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b(?=('s|’s)?)/, match => {
    found.weekday = { day: weekdayNames.indexOf(match[2]!), next: match[1] === "next", explicit: !!match[1] && !match[3] };
  });
  // (下周一定 is "definitely next week".)
  take(/(下个?|这个?|本)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])(?!定)(?=(的)?)/, match => {
    const mark = match[2]!, value = "日天".includes(mark) ? 0 : mark === "7" ? 0 : /\d/.test(mark) ? Number(mark) : chineseDigits[mark]!;
    found.weekday = { day: value, next: !!match[1]?.startsWith("下"), explicit: !!match[1] && !match[3] };
  });
  const on = (index: number) => /\bon\s*$/.test(said.slice(0, index));
  const monthIndex = (name: string) => months.indexOf(name.slice(0, 3));
  take(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*:)/, match => {
    found.date = { month: monthIndex(match[1]!), day: Number(match[2]), explicit: on(match.index) };
  });
  take(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/, match => {
    found.date = { month: monthIndex(match[2]!), day: Number(match[1]), explicit: on(match.index) };
  });
  // 12/11 is a date; 1/2 with a measure after it isn't.
  take(/\b(\d{1,2})\/(\d{1,2})(?!\/|\d)\b(?!\s*(?:cups?|gallons?|quarts?|pints?|lit(?:er|re)s?|ml|oz|ounces?|pounds?|lbs?|kg|kilos?|grams?|g|teaspoons?|tablespoons?|tsp|tbsp|pills?|tablets?|doses?|miles?|km|inch(?:es)?|feet|foot|ft|hours?|hrs?|minutes?|mins?|dozen|slices?|pieces?|servings?|portions?|bottles?|cans?|bags?|boxes?|of)\b)/, match => {
    found.date = { month: Number(match[1]) - 1, day: Number(match[2]), explicit: on(match.index) };
  });
  take(new RegExp(`(\\d{1,2}|[${cn}]+)\\s*月\\s*(\\d{1,2}|[${cn}]+)\\s*(?:日|号)`), match => {
    const month = number(match[1]!), date = number(match[2]!);
    if (month === undefined || date === undefined) return false;
    found.date = { month: month - 1, day: date, explicit: false };
  });

  // The part of the day (an hour said with it takes its half of the day).
  const part = (word: string): Part | undefined => /^(morning|早上|早晨|上午|早)$/.test(word) ? "morning"
    : /^(noon|midday|中午)$/.test(word) ? "noon" : /^(afternoon|下午)$/.test(word) ? "afternoon"
      : /^(evening|傍晚|晚上|晚)$/.test(word) ? "evening" : /^(night)$/.test(word) ? "tonight" : /^凌晨$/.test(word) ? "early" : undefined;
  take(/\b(morning|afternoon|evening|night)\b/, match => { found.part ??= part(match[1]!); });
  take(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)/, match => { found.part ??= part(match[1]!); });

  // The time. A night word right before or after it makes 1 to 4 o'clock after midnight; one elsewhere (tonight's dinner) doesn't, and 傍晚 is dusk.
  const late = (match: RegExpExecArray) => /(?:\btonight|\bat night|今晚|今夜|晚上|明晚)\s*(?:at\s*)?$/.test(said.slice(0, match.index))
    || /^\s*(?:tonight|at night)\b/.test(said.slice(match.index + match[0].length));
  take(/\b(noon|midday)\b/, () => { found.time = { hour: 12, minute: 0 }; });
  take(/\bmidnight\b/, () => { found.time = { hour: 0, minute: 0, zero: true }; });
  take(/\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)?(?![\d:])/, match => {
    if (Number(match[1]) > 24 || Number(match[2]) > 59) return false;
    found.time = { hour: Number(match[1]), minute: Number(match[2]), ...match[3] ? { period: match[3].startsWith("a") ? "am" as const : "pm" as const } : {},
      ...match[1]!.startsWith("0") || Number(match[1]) > 12 ? { zero: true } : {}, late: late(match) };
  });
  take(/\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)(?=\W|$)/, match => {
    if (Number(match[1]) > 12) return false;
    found.time = { hour: Number(match[1]), minute: 0, period: match[2]!.startsWith("a") ? "am" : "pm", late: late(match) };
  });
  take(/\bat\s+(\d{1,2})\b(?!\s*(?:%|percent|minutes?|hours?|days?|people|times|o'clock\s+news))/, match => {
    if (Number(match[1]) > 24) return false;
    found.time = { hour: Number(match[1]), minute: 0, late: late(match) };
  });
  // 一点 and 两点 also mean "a little" and "two points": a time only right after a day or a part of the day, or with 钟, 半 or minutes after it.
  // (Not 早 or 晚 alone: 早一点 and 晚一点 are "a bit earlier/later".) A number is read from its start: no hour from inside 25点 or 100点.
  const dayBefore = /(?:凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|今夜|明早|明晚|今天|明天|后天|今日|明日|(?:周|星期|礼拜)[一二三四五六日天1-7]|[日号])$/;
  take(new RegExp(`(?<![\\d${cn}])(\\d{1,2}|[${cn}]+)\\s*(?:点|點|时)\\s*(钟)?\\s*(半|(\\d{1,2}|[${cn}]+)\\s*分)?`), match => {
    const value = number(match[1]!);
    if (value === undefined || value > 24) return false;
    if (["一", "两"].includes(match[1]!) && !match[2] && !match[3] && !dayBefore.test(said.slice(0, match.index).trimEnd())) return false;
    const minutes = match[3] === "半" ? 30 : match[4] ? number(match[4]) : 0;
    if (minutes === undefined || minutes > 59) return false;
    found.time = { hour: value, minute: minutes, ...value > 12 || value === 0 ? { zero: true } : {}, late: late(match) };
  });

  const any = found.relative !== undefined || found.days !== undefined || found.today || found.weekday !== undefined || found.date !== undefined
    || found.time !== undefined || found.part !== undefined;
  return any ? { found, rest: text } : undefined;
}

// What may be left around a time when that's all a message says: "make it 5pm, thanks", "那就明天早上9点吧".
const fillerWords = new Set(["please", "pls", "ok", "okay", "sure", "yes", "yeah", "yep", "thanks", "thank", "you", "then", "make", "it", "that", "how", "about",
  "let's", "lets", "say", "maybe", "um", "uh", "hmm", "oh", "so", "remind", "me", "to", "at", "on", "by", "around", "the", "a", "an", "for", "and", "set", "is",
  "fine", "good", "great", "works", "instead", "actually", "would", "be", "do"]);
const fillerChinese = /那就|就行|好的|提醒我|提醒|改成|改到|改在|定在|设在|设成|一下|时候|可以|还是|[吧就好嗯我的在呢啊哦到那行吗了再]/g;

/** The message says a time and nothing else: the answer to "when?". */
export function onlyTime(text: string) {
  const result = read(text);
  if (!result) return false;
  const rest = result.rest.replace(fillerChinese, " ");
  return !/[\u3400-\u9fff\d]/.test(rest) && (rest.match(/[a-z']+/g) ?? []).every(word => fillerWords.has(word));
}

/** The hour on a 24-hour clock, from what was said with it. */
function clock(time: NonNullable<Found["time"]>, part: Part | undefined) {
  let value = time.hour;
  // Tonight at 1, 今晚一点, "tonight at 1am": after midnight.
  if (time.late && value >= 1 && value <= 4 && time.period !== "pm") return value + 24;
  if (time.period === "am") value = value === 12 ? 0 : value;
  else if (time.period === "pm") value = value < 12 ? value + 12 : value;
  else if (time.zero) value = time.hour;
  else if (part === "morning" || part === "early") value = value === 12 ? 0 : value;
  else if (part === "noon") value = value >= 1 && value <= 5 ? value + 12 : value;
  else if (part === "afternoon" || part === "evening" || part === "tonight") value = value < 12 ? value + 12 : value === 12 ? 24 : value;
  else if (value >= 1 && value <= 7) value += 12;
  return value;
}

const partTimes: Record<Part, [number, number]> = { morning: [9, 0], noon: [12, 0], afternoon: [15, 0], evening: [19, 0], tonight: [20, 0], early: [6, 0] };
const pad = (value: number) => String(value).padStart(2, "0");
const localText = (local: number) => {
  const date = new Date(local);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
};

/** When the person's words say, as the phone's local time and its instant; null when they say no time, or only one that has passed. */
export function whenFrom(text: string, now: number, zone: string, defaultTime: string | null = null): { local: string; at: number } | null {
  if (!validTimeZone(zone)) return null;
  const found = read(text)?.found;
  if (!found) return null;
  if (found.relative !== undefined) return { at: now + found.relative, local: localText(wall(now + found.relative, zone)) };
  const nowLocal = wall(now, zone), today = Math.floor(nowLocal / day) * day, weekday = new Date(today).getUTCDay();
  let base = today, flexible = true, rollDays = 1;
  // The day: tomorrow, 后天 or in so many days; else a weekday or date said as the time ("on Monday", "next Friday", 下周五); else today or tonight;
  // else a weekday or date. Said with a relative day, a weekday or date is mostly what the reminder is about ("tomorrow about the meeting on Friday").
  const which = found.days !== undefined ? "days" : found.date?.explicit ? "date" : found.weekday?.explicit ? "weekday" : found.today ? "today"
    : found.date ? "date" : found.weekday ? "weekday" : undefined;
  if (which === "days") {
    base = today + found.days! * day;
    flexible = false;
  } else if (which === "date") {
    const said = found.date!, year = new Date(today).getUTCFullYear(), date = Date.UTC(year, said.month, said.day);
    if (said.month < 0 || new Date(date).getUTCMonth() !== said.month || new Date(date).getUTCDate() !== said.day) return null;
    base = date;
    flexible = false;
  } else if (which === "weekday") {
    const monday = (value: number) => (value + 6) % 7;
    const said = found.weekday!;
    const ahead = said.next ? 7 - monday(weekday) + monday(said.day) : (said.day - weekday + 7) % 7;
    base = today + ahead * day;
    rollDays = 7;
    flexible = !said.next && ahead === 0;
  } else if (which === "today") flexible = false;

  let hours: number, minutes: number;
  if (found.time) { hours = clock(found.time, found.part); minutes = found.time.minute; }
  else if (found.part) [hours, minutes] = partTimes[found.part];
  else if (found.keepClock) { const at = new Date(nowLocal); hours = at.getUTCHours(); minutes = at.getUTCMinutes(); }
  else if (found.date || found.weekday || found.days !== undefined || found.today) {
    const preferred = defaultTime && /^([01]\d|2[0-3]):([0-5]\d)$/.exec(defaultTime);
    [hours, minutes] = preferred ? [Number(preferred[1]), Number(preferred[2])] : [9, 0];
  } else return null;
  // Midnight said with today or tonight is the one at the day's end, once today's has passed (just after midnight, 00:30 today is still to come).
  if (which === "today" && found.time?.zero && hours === 0 && base + minutes * minute <= nowLocal) hours = 24;
  if (hours > 28 || minutes > 59) return null;

  let local = base + hours * hour + minutes * minute;
  // A time already past moves on: a time alone or a weekday to its next one, a month and day to next year. "Today" at a past time sets nothing.
  if (local <= nowLocal) {
    if (which === "date") {
      const next = Date.UTC(new Date(base).getUTCFullYear() + 1, found.date!.month, found.date!.day);
      if (new Date(next).getUTCDate() !== found.date!.day) return null;
      local = next + hours * hour + minutes * minute;
    } else if (flexible) local += rollDays * day;
    else return null;
  }
  return { local: localText(local), at: localInstant(local, zone) };
}
