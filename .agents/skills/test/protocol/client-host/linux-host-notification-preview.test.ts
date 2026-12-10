import { expect, test } from "bun:test";
import { preview, replyStart } from "../../../../../apps/linux/src/notifications";

test("Notification previews read escaped source quotes as plain text", () => {
  const reply = ["公开来源原文", "", "### \\*\\*What is a Carfax report?\\*\\*", "",
    "> - When you shop for a used car on the Carfax website", "> - On a car dealer’s website", "",
    "[www.creditkarma.com](<https://www.creditkarma.com/auto/i/how-to-get-free-carfax-report>)"].join("\n");
  expect(preview(reply)).toBe("公开来源原文 What is a Carfax report? When you shop for a used car on the Carfax website On a car dealer’s website www.creditkarma.com");
  expect(preview("> \\[Learn More.\\](https://example.com/a \"/a\") Regular price $31.85 \\~\\~$49.00\\~\\~ with subscription"))
    .toBe("[Learn More.](https://example.com/a \"/a\") Regular price $31.85 $49.00 with subscription");
  expect(preview("Plain **bold** and _em_ text with a [link](https://example.com).")).toBe("Plain bold and em text with a link.");
});

test("Notification previews RB-02 read reply choices as the options, not JSON", () => {
  expect(preview("你想从哪家买？\n\n```ox-choices\n[\"Ulta 买，$18.89\",\"还是 CVS 买，$25.79\"]\n```")).toBe("你想从哪家买？ Ulta 买，$18.89 / 还是 CVS 买，$25.79");
});

// Decision 0097: the start of a reply for a finished task's line in the Main chat (FL-03 reads it through a real Host).
test("A finished-task line starts a reply at a whole word, up to 240 characters, and never cuts a character in half", () => {
  // 240 characters fit whole; 241 are cut to 240 with the ellipsis.
  expect(replyStart("a".repeat(240))).toBe("a".repeat(240));
  expect(replyStart("a".repeat(241))).toBe(`${"a".repeat(239)}…`);
  // The cut falls on a space: the words before it are whole and kept (4-character words, so the 240th character is a space).
  const spaced = Array.from({ length: 80 }, (_, index) => `y${String(index).padStart(3, "0")}`).join(" ");
  expect(replyStart(spaced)).toBe(`${spaced.slice(0, 239)}…`);
  expect(replyStart(spaced).endsWith("y047…")).toBe(true);
  // The cut falls inside a word: it goes back to the space before it (6-character words, so the 240th character is inside word 34).
  const inside = Array.from({ length: 60 }, (_, index) => `x${String(index).padStart(5, "0")}`).join(" ");
  expect(replyStart(inside)).toBe(`${inside.slice(0, 237)}…`);
  expect(replyStart(inside).endsWith("x00033…")).toBe(true);
  // With no space in the last 40 characters (text written without spaces, a long address) it is cut where it falls.
  expect(Array.from(replyStart("你好".repeat(200)))).toHaveLength(240);
  expect(replyStart("你好".repeat(200)).startsWith("你好你好")).toBe(true);
  expect(replyStart(`See ${"a".repeat(300)}`)).toBe(`See ${"a".repeat(235)}…`);
  // A character outside the basic plane counts as one and is never split.
  const emoji = replyStart("😀".repeat(300));
  expect(emoji.isWellFormed()).toBe(true);
  expect(Array.from(emoji)).toEqual([...Array(239).fill("😀"), "…"]);
  // The same plain text as the Inbox preview: markdown folded away, whitespace made one space, nothing for an empty reply.
  expect(replyStart("Plain **bold** and _em_ text.\n\nSecond   line.")).toBe("Plain bold and em text. Second line.");
  expect(replyStart("")).toBe("");
});
