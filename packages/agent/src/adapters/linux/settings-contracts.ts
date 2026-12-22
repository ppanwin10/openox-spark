import { Type } from "typebox";

const strict = { additionalProperties: false };
const purpose = Type.String({ minLength: 1, maxLength: 240 });
const name = Type.String({ minLength: 1, maxLength: 240 });
const domain = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$" });
const model = Type.Object({ provider: name, modelId: name, connectionId: name, thinkingLevel: Type.Optional(name) }, strict);
const section = Type.Union(["general", "connections", "models", "profile", "security", "about", "permissions", "services", "repositories",
  "secrets", "data", "voice", "help", "legal", "browser", "skills", "folders", "websearch", "shopping", "voiceinput"].map(key => Type.Literal(key)));

export const folderRequestAction = "ox.settings.requestFolder";

export const settingsContracts = {
  [folderRequestAction]: {
    description: "Request read-only access to one specific folder on this computer for the current task. Use a known path such as ~/Documents/Project, never Home. The Host asks in chat when necessary. On success continue immediately with ox.fs.list or ox.fs.read under the returned mount. This is not a Space entry, a permanent share or an automatic sync job.",
    inputSchema: Type.Object({ purpose, path: Type.String({ minLength: 3, maxLength: 512, pattern: "^~/" }) }, strict),
    outputSchema: Type.Object({ mount: Type.String(), scope: Type.Union([Type.Literal("request"), Type.Literal("shared")]) }, strict),
  },
  "ox.settings.change": {
    description: "Change exactly one supported preference after a one-time approval. automaticHelp controls unsolicited updates, not existing reminders. finishedLine controls Main chat summaries. runLimitMinutes is one of 30, 60, 120, 240, 480. Use the matching trusted section for private or device-only settings.",
    inputSchema: Type.Object({ purpose, automaticHelp: Type.Optional(Type.Boolean()), finishedLine: Type.Optional(Type.Boolean()),
      runLimitMinutes: Type.Optional(Type.Integer()) }, strict),
    outputSchema: Type.Object({ key: name, value: Type.Union([Type.Boolean(), Type.Integer()]) }, strict),
  },
  "ox.settings.open": {
    description: "Offer the exact Settings page the person needs in this chat. For sign-in use models with provider and optional connectionId, or services with the connector domain. Use the trusted form for secrets and device choices. This only offers a handoff; it does not apply a setting or prove sign-in.",
    inputSchema: Type.Object({ purpose, section, domain: Type.Optional(domain), provider: Type.Optional(name), connectionId: Type.Optional(name) }, strict),
    outputSchema: Type.Object({ state: Type.Literal("awaiting_user"), section }, strict),
  },
  "ox.settings.models": {
    description: "Read configured model choices and account identifiers for a user-requested change. Do not infer an account or ask for credentials.",
    inputSchema: Type.Object({ purpose, provider: Type.Optional(name) }, strict),
    outputSchema: Type.Object({ choices: Type.Array(Type.Object({ provider: name, connectionId: name, models: Type.Array(name) }, strict)) }, strict),
  },
  "ox.settings.chooseModel": {
    description: "Change the default for new conversations after approval. Use an exact model and connection from ox.settings.models. This does not move or change the current chat.",
    inputSchema: Type.Object({ purpose, model }, strict),
    outputSchema: Type.Object({ defaultModel: model }, strict),
  },
  "ox.settings.connector": {
    description: "Pause or resume use of one connector after approval, without deleting it, changing its credentials, disconnecting or detaching it. Use ox.settings.open for setup or reconnection. A resumed connector may still require sign-in.",
    inputSchema: Type.Object({ purpose, domain, enabled: Type.Boolean() }, strict),
    outputSchema: Type.Object({ domain, enabled: Type.Boolean(), revision: Type.Integer({ minimum: 0 }) }, strict),
  },
};

const open = settingsContracts["ox.settings.open"];
export const folderSettingsHandoff = {
  ...open,
  description: `${open.description} For a folder read use ox.settings.requestFolder instead. For an existing Space update check ox.space.list first.`,
  inputSchema: Type.Object({ ...open.inputSchema.properties,
    manageSavedFolders: Type.Optional(Type.Literal(true, { description: "Required only for section folders, when the person explicitly asks to manage saved shares. Never a grant." })),
  }, strict),
};
