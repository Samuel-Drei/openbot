const SKILL_COMMAND = /^\/(learn|curate)(?:\s+([\s\S]*))?$/u;

const LEARN_RULES = [
  "The user asked you to learn a skill with /learn. Gather the source with your tools, then save it as a skill.",
  "First call list_local_skills. When a skill covers the class of task, read it and change it with revise_skill. Use create_skill only when no skill covers it.",
  "Write the procedure that works, in its order, then how the user wants the result and the pitfalls. Do not save secrets, temporary errors or attempts that never worked.",
];

const CURATE_RULES = [
  "The user asked you to tidy your skills with /curate. Call list_local_skills and read the skills that overlap.",
  "For skills that cover the same class of task, put their lessons into one with revise_skill, then turn the others off with set_skill_enabled. Do not uninstall or delete a skill.",
  "Leave a skill that overlaps no other as it is. At the end, tell the user what you merged and turned off.",
];

export function skillCommandPrompt(text: string): string | null {
  const [, command, rest] = SKILL_COMMAND.exec(text.trim()) ?? [];
  if (!command) return null;
  const rules = command === "learn" ? LEARN_RULES : CURATE_RULES;
  const source = rest?.trim() || (command === "learn" ? "The work just done in this chat." : "All skills.");
  return [...rules, "--- request ---", source].join("\n");
}
