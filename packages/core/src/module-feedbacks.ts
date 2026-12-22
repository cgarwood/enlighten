/**
 * The feedbacks of a Companion module to watch, kept in one setting as text:
 * `led-live = input_bg input=2 output=1; name = feedback text="two words"`. In quotes, `\"` is a
 * quote and `\\` a backslash. Here because the driver, the server and the settings form all read it.
 */
import { slugify } from './ids.ts';

export interface WatchedFeedback {
  /** Its name here, a slug. */
  name: string;
  feedbackId: string;
  options: Record<string, string>;
}

/** Text in quotes, and the inside of it. */
const QUOTED = String.raw`"((?:\\.|[^"\\])*)"`;
const PART = new RegExp(`(?:${QUOTED}|[^;"])+`, 'gs');
const OPTION = String.raw`([^\s="]+)=(?:${QUOTED}|([^\s"]*))`;
const OPTIONS = new RegExp(OPTION, 'gs');
const FEEDBACK = new RegExp(String.raw`^\s*([^="]+?)\s*=\s*([^\s="]+)((?:\s+${OPTION})*)\s*$`, 's');

/** Throws an error an admin can read. */
export function parseFeedbacks(text: string): WatchedFeedback[] {
  const result: WatchedFeedback[] = [];
  // Semicolons and spaces inside quotes don't separate anything.
  for (const [part] of text.matchAll(PART)) {
    if (!part.trim()) continue;
    const unfinished = /^\s*([^="]+?)\s*=\s*$/.exec(part);
    if (unfinished) throw new Error(`Choose what “${unfinished[1]}” watches`);
    const match = FEEDBACK.exec(part);
    if (!match) {
      throw new Error(
        `Can't read the feedback “${part.trim()}”; write name = feedback option=value`,
      );
    }
    const name = slugify(match[1]!);
    if (result.some((f) => f.name === name)) throw new Error(`Two feedbacks are named “${name}”`);
    const options: Record<string, string> = {};
    for (const [, key, quoted, bare] of match[3]!.matchAll(OPTIONS)) {
      options[key!] = quoted?.replace(/\\(["\\])/g, '$1') ?? bare ?? '';
    }
    result.push({ name, feedbackId: match[2]!, options });
  }
  return result;
}

/** The text for these feedbacks. One without a feedback gives text that is refused, as it should. */
export function formatFeedbacks(feedbacks: readonly WatchedFeedback[]): string {
  const value = (text: string) =>
    /^[^\s";\\]+$/.test(text) ? text : `"${text.replace(/["\\]/g, '\\$&')}"`;
  return feedbacks
    .map(({ name, feedbackId, options }) =>
      [`${name} = ${feedbackId}`, ...Object.entries(options).map(([k, v]) => `${k}=${value(v)}`)]
        .join(' ')
        .trim(),
    )
    .join('; ');
}
