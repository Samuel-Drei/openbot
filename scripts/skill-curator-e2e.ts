import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InstalledSkill, SetEnabledSkillInput } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { skillCommandPrompt } from "../src/backend/agent/skill-commands";
import { skillLoads } from "../src/backend/agent/skill-loads";
import { SKILL_ARCHIVE_AFTER_MS, SkillCurator } from "../src/main/skill-curator";

const OUT = resolve(import.meta.dirname, "../.openbot-build/skill-curator-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-skill-curator-"));
const start = Date.parse("2026-01-01T00:00:00.000Z");
let now = start;
const loads = new Map<string, string>();
const installed = new Map<string, InstalledSkill>(
  ["idle", "used", "handwritten"].map((id): [string, InstalledSkill] => [
    id,
    { skillId: id, slug: id, name: id, installedVersion: 1, availableVersion: 1, state: "installed", enabled: true },
  ]),
);
const changes: SetEnabledSkillInput[] = [];

const curator = () =>
  new SkillCurator({
    path: join(root, "learned.json"),
    skills: () => ({
      listInstalled: () => Effect.succeed([...installed.values()]),
      setEnabled: (input) =>
        Effect.sync(() => {
          changes.push(input);
          const skill = installed.get(input.skillId);
          assert.ok(skill);
          const next = { ...skill, enabled: input.enabled };
          installed.set(input.skillId, next);
          return next;
        }),
    }),
    lastLoad: (_agentId, slug) => loads.get(slug) ?? null,
    enabled: () => true,
    now: () => now,
  });

const first = curator();
await Effect.runPromise(first.load());
const learner = first.watch({
  read: () => Effect.die("unused"),
  save: (_agentId, draft) => {
    const name = draft.action === "create" ? draft.name : draft.skillId;
    return Effect.succeed({ action: "created", skillId: name, revision: 1, skillName: name });
  },
});
for (const name of ["idle", "used"])
  await Effect.runPromise(
    learner.save("agent", { action: "create", name, description: name, instructions: name }, "automatic"),
  );

now = start + SKILL_ARCHIVE_AFTER_MS;
assert.deepEqual(await Effect.runPromise(first.curate()), [], "Nothing is archived before the limit.");

now = start + SKILL_ARCHIVE_AFTER_MS + 1;
loads.set("used", new Date(now - 1_000).toISOString());
const restarted = curator();
await Effect.runPromise(restarted.load());
assert.deepEqual(await Effect.runPromise(restarted.curate()), ["idle"]);
assert.equal(installed.get("used")?.enabled, true);
assert.equal(installed.get("handwritten")?.enabled, true);

const idle = installed.get("idle");
assert.ok(idle);
installed.set("idle", { ...idle, enabled: true });
assert.deepEqual(await Effect.runPromise(restarted.curate()), [], "A skill that the user turns on again stays on.");

assert.ok(skillCommandPrompt("/learn the release steps")?.endsWith("the release steps"));
assert.ok(skillCommandPrompt("/curate")?.includes("set_skill_enabled"));
assert.equal(skillCommandPrompt("/learning is fun"), null);
assert.equal(skillCommandPrompt("Please /learn this"), null);

for (const item of [
  { type: "toolCall", name: "Skill", skill: "release-notes" },
  { type: "toolCall", name: "skill", arguments: { id: "release-notes" } },
])
  assert.deepEqual(skillLoads(item, []), [{ skill: "release-notes", path: null }], item.name);

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed: true, changes }, null, 2)}\n`);
await rm(root, { recursive: true, force: true });
process.stdout.write("skill curator: passed\n");
