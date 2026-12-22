import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import type { SkillLearner } from "../backend/agent/skill-learning";
import { PreferenceStore } from "./preference-file";
import type { SkillMarketplaceService } from "./skill-marketplace-service";

const logger = createOpenBotLogger("skill-curator");

export const SKILL_ARCHIVE_AFTER_MS = 30 * 24 * 60 * 60_000;
const CURATE_EVERY_MS = 24 * 60 * 60_000;

interface LearnedSkill {
  agentId: string;
  skillId: string;
  learnedAt: string;
}

interface LearnedSkills {
  skills: LearnedSkill[];
}

function isLearnedSkill(value: unknown): value is LearnedSkill {
  return isDynamicRecord(value) && isString(value.agentId) && isString(value.skillId) && isString(value.learnedAt);
}

function decodeLearnedSkills(parsed: unknown): LearnedSkills | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.skills)) return null;
  return { skills: parsed.skills.filter(isLearnedSkill) };
}

export interface SkillCuratorOptions {
  path: string;
  skills(): Pick<SkillMarketplaceService, "listInstalled" | "setEnabled">;
  lastLoad(agentId: string, slug: string): string | null;
  enabled(): boolean;
  now?(): number;
}

export class SkillCurator {
  readonly #options: SkillCuratorOptions;
  readonly #learned: PreferenceStore<LearnedSkills>;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SkillCuratorOptions) {
    this.#options = options;
    this.#learned = new PreferenceStore({
      path: options.path,
      defaultValue: { skills: [] },
      decode: decodeLearnedSkills,
    });
  }

  load() {
    return this.#learned.load();
  }

  watch(learner: SkillLearner): SkillLearner {
    return {
      read: (skillId) => learner.read(skillId),
      save: (agentId, draft, source) =>
        learner
          .save(agentId, draft, source)
          .pipe(
            Effect.tap((event) =>
              draft.action === "create" || this.#tracks(agentId, event.skillId)
                ? this.#remember(agentId, event.skillId).pipe(Effect.ignore)
                : Effect.void,
            ),
          ),
    };
  }

  start(): void {
    const curate = () =>
      void Effect.runPromise(this.curate()).catch((error) => logger.warn("Could not curate skills.", { error }));
    this.#timer = setInterval(curate, CURATE_EVERY_MS);
    curate();
  }

  dispose(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  readonly curate = Effect.fn("SkillCurator.curate")(function* (this: SkillCurator) {
    const archived: string[] = [];
    if (!this.#options.enabled()) return archived;
    const skills = this.#options.skills();
    const now = this.#options.now?.() ?? Date.now();
    for (const learned of this.#learned.get().skills) {
      const { agentId, skillId } = learned;
      const installed = yield* skills.listInstalled(agentId).pipe(Effect.orElseSucceed(() => []));
      const skill = installed.find((each) => each.skillId === skillId);
      if (!skill || skill.enabled === false) continue;
      const lastLoad = this.#options.lastLoad(agentId, skill.slug);
      const lastUse = Math.max(Date.parse(learned.learnedAt), lastLoad ? Date.parse(lastLoad) : 0);
      if (!(now - lastUse > SKILL_ARCHIVE_AFTER_MS)) continue;
      const done = yield* skills.setEnabled({ agentId, skillId, enabled: false }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!done) continue;
      yield* this.#forget(agentId, skillId);
      archived.push(skillId);
    }
    return archived;
  });

  #tracks(agentId: string, skillId: string): boolean {
    return this.#learned.get().skills.some((each) => each.agentId === agentId && each.skillId === skillId);
  }

  #others(agentId: string, skillId: string): LearnedSkill[] {
    return this.#learned.get().skills.filter((each) => each.agentId !== agentId || each.skillId !== skillId);
  }

  #remember(agentId: string, skillId: string) {
    const learnedAt = new Date(this.#options.now?.() ?? Date.now()).toISOString();
    return this.#learned.set({ skills: [...this.#others(agentId, skillId), { agentId, skillId, learnedAt }] });
  }

  #forget(agentId: string, skillId: string) {
    return this.#learned.set({ skills: this.#others(agentId, skillId) });
  }
}
