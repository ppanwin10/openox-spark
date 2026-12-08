import { expect, test } from "bun:test";
import { onlyTime, whenFrom } from "../../../../../apps/linux/src/phone-when";

// WR-37 (decision 0082, 12b): times worked out by the core from the person's words, never by the model.
const zone = "America/Los_Angeles";
const monday = Date.parse("2026-12-07T18:00:00Z"); // Monday 12-07, 10:00 in Los Angeles
const at = (text: string, now = monday, defaultTime: string | null = null) => whenFrom(text, now, zone, defaultTime)?.local ?? null;

test("WR-37 (decision 0082): English phrases give the expected local time", () => {
  const cases: [string, string | null][] = [
    ["Remind me on Friday at 3pm to pay the rent", "2026-12-11T15:00"],
    ["remind me friday at 3 pm", "2026-12-11T15:00"],
    ["tomorrow at 9", "2026-12-08T09:00"],
    ["tomorrow at 9am to call the bank", "2026-12-08T09:00"],
    ["in 2 minutes", "2026-12-07T10:02"],
    ["in an hour", "2026-12-07T11:00"],
    ["in 90 minutes", "2026-12-07T11:30"],
    ["in 3 days", "2026-12-10T10:00"],
    ["in 2 weeks at 8am", "2026-12-21T08:00"],
    ["tonight", "2026-12-07T20:00"],
    ["tonight at 8:30", "2026-12-07T20:30"],
    ["tomorrow morning", "2026-12-08T09:00"],
    ["tomorrow evening at 7", "2026-12-08T19:00"],
    ["tomorrow", "2026-12-08T09:00"],
    ["the day after tomorrow at noon", "2026-12-09T12:00"],
    ["this Friday", "2026-12-11T09:00"],
    ["next Friday at 8am", "2026-12-18T08:00"],
    ["on Monday at 9", "2026-12-14T09:00"],
    ["at 3", "2026-12-07T15:00"],
    ["at 9", "2026-12-08T09:00"],
    ["at 12", "2026-12-07T12:00"],
    ["at noon", "2026-12-07T12:00"],
    ["at midnight", "2026-12-08T00:00"],
    ["at 3:30 pm", "2026-12-07T15:30"],
    ["at 15:00", "2026-12-07T15:00"],
    ["at 10am", "2026-12-08T10:00"],
    ["Dec 11 at 3pm", "2026-12-11T15:00"],
    ["December 11", "2026-12-11T09:00"],
    ["on 11 December at 6 pm", "2026-12-11T18:00"],
    ["12/11 at 4pm", "2026-12-11T16:00"],
    ["Dec 1", "2027-12-01T09:00"],
    ["Jan 2 at 10am", "2027-01-02T10:00"],
    ["every morning at 8", "2026-12-08T08:00"],
    ["every evening", "2026-12-07T19:00"],
    ["this afternoon", "2026-12-07T15:00"],
    ["remind me to call mom", null],
    ["What's a quick dinner with tomatoes and eggs?", null],
    ["I have 3 cats and 2 dogs", null],
    // The parser only reads times; whether a message asks for a reminder is the proposal's job.
    ["Is 4 pm a good time to swim?", "2026-12-07T16:00"],
  ];
  for (const [text, expected] of cases) expect([text, at(text)]).toEqual([text, expected]);
});

test("WR-37 (decision 0082): Chinese phrases give the expected local time", () => {
  const cases: [string, string | null][] = [
    ["周五下午三点提醒我交房租", "2026-12-11T15:00"],
    ["明天早上9点", "2026-12-08T09:00"],
    ["明早八点叫我", "2026-12-08T08:00"],
    ["两小时后提醒我", "2026-12-07T12:00"],
    ["半小时后", "2026-12-07T10:30"],
    ["10分钟后", "2026-12-07T10:10"],
    ["三天后", "2026-12-10T10:00"],
    ["后天", "2026-12-09T09:00"],
    ["大后天下午两点", "2026-12-10T14:00"],
    ["今晚8点", "2026-12-07T20:00"],
    ["今天晚上七点半", "2026-12-07T19:30"],
    ["下周五早上八点", "2026-12-18T08:00"],
    ["这周五", "2026-12-11T09:00"],
    ["星期五晚上7点半", "2026-12-11T19:30"],
    ["礼拜三", "2026-12-09T09:00"],
    ["周日中午", "2026-12-13T12:00"],
    ["12月11日下午3点", "2026-12-11T15:00"],
    ["12月11号", "2026-12-11T09:00"],
    ["3点半", "2026-12-07T15:30"],
    ["十二点", "2026-12-07T12:00"],
    ["中午", "2026-12-07T12:00"],
    ["晚上十点十五分", "2026-12-07T22:15"],
    ["上午10点", "2026-12-08T10:00"],
    ["每天早上8点", "2026-12-08T08:00"],
    ["番茄炒蛋怎么做？", null],
    ["提醒我给妈妈打电话", null],
    ["我有3只猫", null],
    // 一点 and 两点 also mean "a little" and "two points": a time only with a day, a part of the day, 钟, 半 or minutes.
    ["多喝一点水", null],
    ["我有两点建议", null],
    ["下午一点", "2026-12-07T13:00"],
    ["一点钟", "2026-12-07T13:00"],
  ];
  for (const [text, expected] of cases) expect([text, at(text)]).toEqual([text, expected]);
});

test("WR-37 (decision 0082): the day itself, the default reminder time, past times and the instant", () => {
  // A day without a time uses the default reminder time.
  expect(at("tomorrow", monday, "07:45")).toBe("2026-12-08T07:45");
  expect(at("明天", monday, "07:45")).toBe("2026-12-08T07:45");
  // On Friday at 16:00, "Friday at 3pm" is next week's; "Friday at 5pm" is today's.
  const friday = Date.parse("2026-12-12T00:00:00Z"); // Friday 12-11, 16:00
  expect(at("Friday at 3pm", friday)).toBe("2026-12-18T15:00");
  expect(at("Friday at 5pm", friday)).toBe("2026-12-11T17:00");
  expect(at("at 3", friday)).toBe("2026-12-12T15:00");
  // Today with its time already past, and nothing else, gives nothing to set.
  expect(at("today at 9am")).toBeNull();
  // The instant is the local time in the zone: 15:00 PST is 23:00 UTC.
  expect(whenFrom("Friday at 3pm", monday, zone)?.at).toBe(Date.parse("2026-12-11T23:00:00Z"));
  // Minutes and hours count from now exactly.
  expect(whenFrom("in 2 minutes", monday, zone)?.at).toBe(monday + 120_000);
  // Another zone: the same words, the same wall time there.
  expect(whenFrom("tomorrow at 9", monday, "Asia/Shanghai")?.local).toBe("2026-12-09T09:00");
});

test("WR-37 (decision 0082): the year's end and daylight saving", () => {
  const newYearsEve = Date.parse("2026-12-31T20:00:00Z"); // 12-31, 12:00 in Los Angeles
  expect(at("tomorrow at 9", newYearsEve)).toBe("2027-01-01T09:00");
  expect(at("Friday at 3pm", newYearsEve)).toBe("2027-01-01T15:00");
  // 2027-03-14 02:30 doesn't exist in Los Angeles (clocks go from 02:00 to 03:00): the reminder is at the first time that does.
  const march = Date.parse("2027-03-10T18:00:00Z");
  expect(whenFrom("Mar 14 at 2:30am", march, zone)?.at).toBe(Date.parse("2027-03-14T10:00:00Z"));
  // 2027-11-07 01:30 happens twice: the first one.
  const november = Date.parse("2027-11-03T18:00:00Z");
  expect(whenFrom("Nov 7 at 1:30am", november, zone)?.at).toBe(Date.parse("2027-11-07T08:30:00Z"));
});

test("WR-37 (decision 0082): a time said among other days, dates and numbers", () => {
  const cases: [string, string | null][] = [
    // A relative day beats a weekday or date named for something else.
    ["remind me tomorrow about friday's meeting", "2026-12-08T09:00"],
    ["明天提醒我周五要开会", "2026-12-08T09:00"],
    ["tomorrow at 5 remind me to pay the may 15 bill", "2026-12-08T17:00"],
    // A fraction with a measure isn't a date; 以后天天 isn't 后天.
    ["remind me tomorrow to buy 1/2 gallon of milk", "2026-12-08T09:00"],
    ["remind me to buy 1/2 cup of sugar", null],
    ["以后天天提醒我吃药", null],
    // 一点/两点 as "a little": skipped, and the time after it is read; a time when a day or part of the day is right before it, or 钟, 半 or minutes after.
    ["买一点水果，三点提醒我", "2026-12-07T15:00"],
    ["我想吃一点东西，下午三点提醒我", "2026-12-07T15:00"],
    ["明天提醒我多喝一点水", "2026-12-08T09:00"],
    ["明天一点开会", "2026-12-08T13:00"],
    ["两点钟提醒我", "2026-12-07T14:00"],
    // Midnight with today or tonight is the one coming.
    ["今晚零点提醒我", "2026-12-08T00:00"],
    ["tonight at midnight", "2026-12-08T00:00"],
    ["明天零点", "2026-12-08T00:00"],
    // 早一点 and 晚一点 are "a bit earlier/later".
    ["明天早一点叫我", "2026-12-08T09:00"],
    ["提醒我明天晚一点出门", "2026-12-08T09:00"],
    ["今晚早一点睡", "2026-12-07T20:00"],
    // A number that isn't an hour is passed over whole: no hour inside it.
    ["我有25点积分，明天提醒我兑换", "2026-12-08T09:00"],
    ["明天提醒我把30点经验用掉", "2026-12-08T09:00"],
    ["提醒我明天用掉二十五点积分", "2026-12-08T09:00"],
    ["明天提醒我100点", "2026-12-08T09:00"],
    // Today and tonight beat a weekday or date the reminder is about; a day said as the time (on, this, next, 下, 这, 本) beats them.
    ["remind me tonight about friday's dinner", "2026-12-07T20:00"],
    ["提醒我今晚准备周五的会议", "2026-12-07T20:00"],
    ["remind me today at 5 about the dec 20 deadline", "2026-12-07T17:00"],
    ["I'm busy today, remind me next Friday at 3", "2026-12-18T15:00"],
    ["Today is my day off. Remind me on Monday to call the bank", "2026-12-14T09:00"],
    ["提醒我明天准备下周五的会议", "2026-12-08T09:00"],
    ["今天别提醒我，下周五下午三点再说", "2026-12-18T15:00"],
    // Tomorrow, 明天 or in so many days is the day even with on, next, this, 下 or 这 before the weekday or date the reminder is about.
    ["remind me tomorrow about the meeting on friday", "2026-12-08T09:00"],
    ["remind me tomorrow about the party next saturday", "2026-12-08T09:00"],
    ["remind me tomorrow about the deadline on dec 20", "2026-12-08T09:00"],
    ["明天提醒我下周五开会", "2026-12-08T09:00"],
    ["明天提醒我这周五交报告", "2026-12-08T09:00"],
    // 下周一定 is "definitely next week", not next Monday.
    ["明天提醒我下周一定要交报告", "2026-12-08T09:00"],
    ["提醒我下周一定要交报告", null],
    ["提醒我今晚准备下周五的会议", "2026-12-07T20:00"],
    // Tonight or in the evening, 1 to 4 o'clock is after midnight.
    ["提醒我今晚一点睡觉", "2026-12-08T01:00"],
    ["tonight at 1", "2026-12-08T01:00"],
    ["明晚一点", "2026-12-09T01:00"],
    ["tonight at 11", "2026-12-07T23:00"],
    ["today at 25:00", null],
    ["tonight at 1am", "2026-12-08T01:00"],
    ["remind me tonight at 2 am", "2026-12-08T02:00"],
    ["at 1 tonight", "2026-12-08T01:00"],
    // Only when the night word is said with the time: an evening the reminder is about keeps its afternoon hour, and 傍晚 (dusk) is p.m.
    ["remind me at 3 to prep for the evening event", "2026-12-07T15:00"],
    ["remind me at 2 about tonight's dinner", "2026-12-07T14:00"],
    ["remind me at 4 to set the night alarm", "2026-12-07T16:00"],
    ["三点提醒我准备今晚的晚饭", "2026-12-07T15:00"],
    ["傍晚四点提醒我收衣服", "2026-12-07T16:00"],
  ];
  for (const [text, expected] of cases) expect([text, at(text)]).toEqual([text, expected]);
  // Just after midnight, 00:30 today is still to come; tonight's midnight is the next one.
  const tuesday = Date.parse("2026-12-08T08:10:00Z"); // Tuesday 12-08, 00:10 in Los Angeles
  for (const [text, expected] of [["today at 0:30", "2026-12-08T00:30"], ["今天零点半提醒我", "2026-12-08T00:30"], ["tonight at midnight", "2026-12-09T00:00"]]) {
    expect([text, at(text!, tuesday)]).toEqual([text, expected]);
  }
});

test("WR-35f (decision 0082): a message that's only a time", () => {
  for (const text of ["tomorrow at 9", "9am tomorrow please", "make it 5pm", "Remind me tomorrow at 9", "Tomorrow at 9, thanks!", "明天早上9点", "那就明天早上9点吧", "明天提醒我"]) {
    expect([text, onlyTime(text)]).toEqual([text, true]);
  }
  for (const text of ["Remind me to buy milk at 5pm", "Remember my dentist is on Friday", "提醒我明天买牛奶", "What's the weather tomorrow?", "hello", "明天到公司提醒我"]) {
    expect([text, onlyTime(text)]).toEqual([text, false]);
  }
});
