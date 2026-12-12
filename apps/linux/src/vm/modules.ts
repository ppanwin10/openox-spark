import { approvalsModule } from "./approvals";
import { browserModule } from "./browser/index";
import { computerUseModule } from "./computer-use";
import type { VMFactory } from "./context";
import { conversationsModule } from "./conversations";
import { mediaModule } from "./media";
import { fileToolsModule } from "./file-tools";
import { foldersModule } from "./folders";
import { researchScreenModule } from "./research-screen";
import { webSearchModule } from "./web-search";
import { modelsModule } from "./models";
import { schedulesModule } from "./schedules";
import { servicesModule } from "./services/index";
import { skillsModule } from "./skills";
import { webModule } from "./web";
import { personalAgentModule } from "./personal-agent";
import { reviewModule } from "./review";
import { watchesModule } from "./watches";
import { goalsModule } from "./goals";
import { libraryModule } from "./library";
import { discoveryModule } from "./discovery";
import { identityModule } from "./identity";
import { directNetworkModule } from "./direct-network";
import { phoneModule } from "./phone";
import { combineModule } from "./combine";
import { combinePackageModule } from "./combine-package";
import { offlineEditsModule } from "./offline-edits";
import { combineEnabled } from "../config";
import type { VMContext } from "./context";

/** Decision 0082: what the core inside the iPhone app runs without: a browser and the services that use it, folders, research screens, direct network
 * access, the computer, and work that runs by itself (schedules, watches). */
export const phoneExcluded: readonly VMFactory[] = [browserModule, servicesModule, foldersModule, researchScreenModule, directNetworkModule, computerUseModule, schedulesModule, watchesModule];
export const factories: VMFactory[] = [approvalsModule, webModule, browserModule, servicesModule, skillsModule, schedulesModule, conversationsModule, modelsModule, mediaModule, fileToolsModule, foldersModule, researchScreenModule, webSearchModule, personalAgentModule, reviewModule, watchesModule, goalsModule, libraryModule, discoveryModule, identityModule, directNetworkModule, computerUseModule, offlineEditsModule];
/** Decision 0083: joining a computer with data, with OPENOX_COMBINE; nothing with it off. Every Host takes an import in (a device joining a computer; part
 * 3b, a computer's copy kept on This iPhone) and gives its package (This iPhone's when it joins; a computer's for Keep a copy), under one route. */
const combineSides: VMFactory = async (context: VMContext) => {
  if (!combineEnabled()) return {};
  const take = await combineModule(context), give = await combinePackageModule(context);
  const taking = take.routes!.combine!, giving = give.routes!.combine!;
  return { ...take, routes: { ...take.routes, combine: (request, url, parts, owner) => parts[0] === "package" ? giving(request, url, parts, owner) : taking(request, url, parts, owner) } };
};
factories.push(combineSides);
/** Decision 0082 (12b): This iPhone's own module (its cards, reminders and proposals) is only in the phone's set. */
export const phoneFactories: VMFactory[] = [...factories.filter(factory => !phoneExcluded.includes(factory)), phoneModule];
