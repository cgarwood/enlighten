/** What the two settings of our own say: which variables to show and which feedbacks to watch. */
import { slugify } from '@enlighten/core';

/** Whether a variable is wanted, from names with `*` for anything, separated by commas. */
export function variableFilter(text: string): (id: string) => boolean {
  const patterns = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const source = part
        .split('*')
        .map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      return new RegExp(`^${source}$`, 'i');
    });
  return (id) => patterns.some((pattern) => pattern.test(id));
}

export interface WatchedFeedback {
  /** Its name here, a slug. */
  name: string;
  feedbackId: string;
  options: Record<string, string>;
}

/** Parse `led-live = input_bg input=2 output=1; name = feedback text="two words"`. */
export function parseFeedbacks(text: string): WatchedFeedback[] {
  const result: WatchedFeedback[] = [];
  // Semicolons and spaces inside quotes don't separate anything.
  for (const part of text.match(/(?:"[^"]*"|[^;"])+/g) ?? []) {
    if (!part.trim()) continue;
    const match = /^\s*([^="]+?)\s*=\s*([^\s="]+)((?:\s+[^\s="]+=(?:"[^"]*"|[^\s"]*))*)\s*$/.exec(
      part,
    );
    if (!match) {
      throw new Error(
        `Can't read the feedback “${part.trim()}”; write name = feedback option=value`,
      );
    }
    const name = slugify(match[1]!);
    if (result.some((f) => f.name === name)) throw new Error(`Two feedbacks are named “${name}”`);
    const options: Record<string, string> = {};
    for (const [, key, quoted, bare] of match[3]!.matchAll(/([^\s="]+)=(?:"([^"]*)"|([^\s"]*))/g)) {
      options[key!] = quoted ?? bare ?? '';
    }
    result.push({ name, feedbackId: match[2]!, options });
  }
  return result;
}
