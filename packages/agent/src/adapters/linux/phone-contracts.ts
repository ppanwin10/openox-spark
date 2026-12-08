import { Type } from "typebox";

const strict = { additionalProperties: false };
/** Decision 0082 (12b): what a request on This iPhone can need a computer for. */
export const phoneKinds = ["scheduled", "website", "computer", "folders", "connectors", "devices", "background"] as const;
export type PhoneKind = typeof phoneKinds[number];

export const phoneContracts = {
  "ox.phone.needsComputer": {
    description: "This iPhone only. Tells the person that this request needs OpenOx on a computer that stays on: a card the first time for each kind, one line after that. "
      + "Answer what you can first, then call it once. Kinds: scheduled (work at set times or repeated: give remindAt, the next time with its offset, timeZone and reminder, a short request "
      + "to run then such as \"Check the price of …\", so the person can choose a reminder instead), website (signing in or filling in forms on a website: give its url), computer (using a computer), "
      + "folders (a computer's folders), connectors (email, calendars and other connected services), devices (using OpenOx from another device), background (working after the app is closed). "
      + "The person sees what it shows; don't repeat it.",
    inputSchema: Type.Object({
      purpose: Type.String({ minLength: 1, maxLength: 240 }),
      kind: Type.Union(phoneKinds.map(kind => Type.Literal(kind))),
      url: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
      remindAt: Type.Optional(Type.String({ format: "date-time" })),
      timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
      reminder: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    }, strict),
    outputSchema: Type.Object({ shown: Type.Union([Type.Literal("card"), Type.Literal("line")]), note: Type.String() }, strict),
  },
};
