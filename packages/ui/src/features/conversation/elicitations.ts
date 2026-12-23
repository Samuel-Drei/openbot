const ELICITATION_GROUP = /<ElicitationsGroup\b([^<>]*)>([\s\S]*?)<\/ElicitationsGroup>/gu;
const ELICITATION = /<Elicitation\b([^<>]*?)\/?>/gu;
const ATTRIBUTE = /(\w+)="([^"]*)"/gu;
const CODE_FENCE = /^ {0,3}(?:```|~~~)/gmu;
const ENTITIES: Readonly<Record<string, string>> = {
  "&quot;": '"',
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
};

function attribute(attributes: string, name: string): string {
  const value = [...attributes.matchAll(ATTRIBUTE)].find((match) => match[1] === name)?.[2] ?? "";
  return value.replace(/&(?:quot|apos|lt|gt|amp);/gu, (entity) => ENTITIES[entity] ?? entity).trim();
}

function insideCode(text: string, offset: number): boolean {
  return (text.slice(0, offset).match(CODE_FENCE)?.length ?? 0) % 2 === 1;
}

export function readableElicitations(body: string): string {
  return body.replace(ELICITATION_GROUP, (block: string, group: string, items: string, offset: number) => {
    if (insideCode(body, offset)) return block;
    const options = [...items.matchAll(ELICITATION)]
      .map((match) => attribute(match[1] ?? "", "label") || attribute(match[1] ?? "", "query"))
      .filter(Boolean);
    if (options.length === 0) return block;
    const message = attribute(group, "message");
    const list = options.map((option, index) => `${index + 1}. ${option}`).join("\n");
    return `\n\n${message ? `**${message}**\n\n` : ""}${list}\n\n`;
  });
}
