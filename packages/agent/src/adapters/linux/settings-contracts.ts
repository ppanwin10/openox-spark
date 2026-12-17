import { Type } from "typebox";

const strict = { additionalProperties: false };
const purpose = Type.String({ minLength: 1, maxLength: 240 });
const name = Type.String({ minLength: 1, maxLength: 240 });
const domain = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$" });
const model = Type.Object({ provider: name, modelId: name, connectionId: name, thinkingLevel: Type.Optional(name) }, strict);
const section = Type.Union(["general", "connections", "models", "profile", "security", "about", "permissions", "services", "repositories",
  "secrets", "data", "voice", "help", "legal", "browser", "skills", "folders", "websearch", "shopping", "voiceinput"].map(key => Type.Literal(key)));

export const settingsContracts = {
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
