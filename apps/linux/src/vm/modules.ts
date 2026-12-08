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
import { combineEnabled } from "../config";
import type { VMContext } from "./context";

/** Decision 0082: what the core inside the iPhone app runs without: a browser and the services that use it, folders, research screens, direct network
 * access, the computer, and work that runs by itself (schedules, watches). */
export const phoneExcluded: readonly VMFactory[] = [browserModule, servicesModule, foldersModule, researchScreenModule, directNetworkModule, computerUseModule, schedulesModule, watchesModule];
export const factories: VMFactory[] = [approvalsModule, webModule, browserModule, servicesModule, skillsModule, schedulesModule, conversationsModule, modelsModule, mediaModule, fileToolsModule, foldersModule, researchScreenModule, webSearchModule, personalAgentModule, reviewModule, watchesModule, goalsModule, libraryModule, discoveryModule, identityModule, directNetworkModule, computerUseModule];
/** Decision 0083: joining a computer with data, with OPENOX_COMBINE: the computer's side on computers, the package on This iPhone; nothing with it off. */
const gated = (factory: VMFactory): VMFactory => (context: VMContext) => combineEnabled() ? factory(context) : {};
const computerCombine = gated(combineModule);
factories.push(computerCombine);
/** Decision 0082 (12b): This iPhone's own module (its cards, reminders and proposals) is only in the phone's set. */
export const phoneFactories: VMFactory[] = [...factories.filter(factory => !phoneExcluded.includes(factory) && factory !== computerCombine), phoneModule, gated(combinePackageModule)];
