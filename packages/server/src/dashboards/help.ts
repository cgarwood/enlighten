/**
 * Loads help topics: Markdown files under `help/` in the dashboards folder.
 *
 * ```
 * help/getting-started.md        topic `getting-started`
 * help/main/power.md             topic `main/power`
 * help/_sections/contact.md      a section: not a topic, only `!include`d
 * ```
 *
 * A topic may start with YAML front matter between `---` lines ({@link HelpFrontMatter}).
 * A line that is only `!include path.md` is replaced by that file (relative to the including
 * file, never outside `help/`, its own front matter dropped). Files and folders whose names
 * start with `_` are sections: they can be included but are not topics themselves.
 *
 * Topics are rendered to HTML here. Raw HTML in the Markdown is shown as text. Links to other
 * topics (`[Power](power.md)`) carry `data-topic`, other links open in a new tab, and relative
 * images and files are served from the dashboards folder.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import { LineCounter, parseDocument } from 'yaml';
import { slugify } from '@enlighten/core';
import {
  HelpFrontMatter,
  type HelpTab,
  type HelpTopic,
  type Issue,
} from '@enlighten/core/dashboard';

export const HELP_DIR = 'help';
const INCLUDE = /^[ \t]*!include[ \t]+(\S+)[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const MAX_INCLUDE_DEPTH = 10;

export interface HelpLoadResult {
  topics: Record<string, HelpTopic>;
  issues: Issue[];
}

interface RenderEnv {
  /** The file being rendered, relative to the dashboards folder. */
  file: string;
  [key: string]: unknown;
}

const fileOf = (env: unknown) => (env as RenderEnv | undefined)?.file ?? `${HELP_DIR}/index.md`;

const md = new MarkdownIt({ html: false, linkify: true, typographer: true });

const decode = (text: string) => {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
};

const hasScheme = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href);

/** A relative link or image path, resolved from `file`; undefined if it leaves the folder. */
function resolveRelative(file: string, target: string): string | undefined {
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
  return joined.startsWith('../') || joined === '..' || path.posix.isAbsolute(joined)
    ? undefined
    : joined;
}

const isSection = (rel: string) => rel.split('/').some((part) => part.startsWith('_'));

/** `help/main/Power.md` → `main/power`. */
export function helpTopicId(rel: string): string {
  return rel
    .replace(/^help\//, '')
    .replace(/\.md$/i, '')
    .split('/')
    .map((part) => slugify(part))
    .join('/');
}

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const href = String(token.attrGet('href') ?? '');
  if (hasScheme(href) || href.startsWith('//')) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  } else if (href && !href.startsWith('#') && !href.startsWith('/')) {
    const [target = '', fragment] = href.split('#');
    const resolved = resolveRelative(fileOf(env), decode(target));
    if (resolved && /\.md$/i.test(resolved) && resolved.startsWith(`${HELP_DIR}/`)) {
      token.attrSet('href', `#${fragment ?? ''}`);
      token.attrSet('data-topic', helpTopicId(resolved));
    } else if (resolved) {
      token.attrSet('href', `/api/dashboard-files/${encodeURI(resolved)}`);
      token.attrSet('target', '_blank');
    }
  }
  return self.renderToken(tokens, idx, options);
};

const renderImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const src = String(token.attrGet('src') ?? '');
  if (src && !hasScheme(src) && !src.startsWith('/')) {
    const resolved = resolveRelative(fileOf(env), decode(src));
    token.attrSet('src', resolved ? `/api/dashboard-files/${encodeURI(resolved)}` : '');
  }
  const image = renderImage(tokens, idx, options, env, self);
  if (!(token.meta as { figure?: boolean } | null)?.figure || !token.children?.length) return image;
  return `${image}<figcaption>${self.renderInline(token.children, options, env)}</figcaption>`;
};

// A picture in a paragraph of its own is a figure, with its text as the caption.
md.core.ruler.push('figures', (state) => {
  state.tokens.forEach((token, i) => {
    const open = state.tokens[i - 1];
    const close = state.tokens[i + 1];
    const image = token.children?.length === 1 ? token.children[0] : undefined;
    if (image?.type !== 'image' || open?.type !== 'paragraph_open' || !close) return;
    open.tag = close.tag = 'figure';
    open.hidden = close.hidden = false;
    image.meta = { figure: true };
  });
});

/**
 * Each `##` section of a rendered topic, for a guide with tabs. What comes before the first one
 * (less the title, which the guide shows itself) is repeated on every tab.
 */
function tabsOf(html: string): HelpTab[] {
  // Raw HTML is off, so these tags only come from headings.
  const sections = html.split(/(?=<h2>)/);
  const intro = sections[0]?.startsWith('<h2>') ? '' : (sections.shift() ?? '');
  const lead = intro.replace(/<h1>[\s\S]*?<\/h1>\s*/, '');
  return sections.map((section) => {
    const [, heading = '', body = ''] = /^<h2>([\s\S]*?)<\/h2>\s*([\s\S]*)$/.exec(section) ?? [];
    const title = md.utils.unescapeAll(heading.replace(/<[^>]*>/g, ''));
    return { id: slugify(title), title, html: lead + body };
  });
}

/** Split off front matter. `bodyLine` is the 1-based line the body starts on. */
function splitFrontMatter(text: string): {
  yaml?: string;
  yamlLine: number;
  body: string;
  bodyLine: number;
} {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n');
  if (lines[0]?.trim() !== '---') return { yamlLine: 1, body: clean, bodyLine: 1 };
  const end = lines.findIndex(
    (line, i) => i > 0 && (line.trim() === '---' || line.trim() === '...'),
  );
  if (end < 0) return { yamlLine: 1, body: clean, bodyLine: 1 };
  return {
    yaml: lines.slice(1, end).join('\n'),
    yamlLine: 2,
    body: lines.slice(end + 1).join('\n'),
    bodyLine: end + 2,
  };
}

class HelpLoader {
  readonly issues: Issue[] = [];
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  issue(message: string, file: string, line?: number) {
    this.issues.push({ severity: 'error', message, file, line });
  }

  /** Every `.md` under `help/`, relative to the root, sorted. */
  files(dir = HELP_DIR): string[] {
    let names: string[];
    try {
      names = readdirSync(path.join(this.#root, dir)).sort();
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const name of names) {
      const rel = `${dir}/${name}`;
      let stat;
      try {
        stat = statSync(path.join(this.#root, rel));
      } catch {
        continue;
      }
      if (stat.isDirectory()) out.push(...this.files(rel));
      else if (stat.isFile() && /\.md$/i.test(name)) out.push(rel);
    }
    return out;
  }

  read(file: string): string | undefined {
    try {
      return readFileSync(path.join(this.#root, file), 'utf8');
    } catch {
      return undefined;
    }
  }

  topic(file: string): HelpTopic | undefined {
    const text = this.read(file);
    if (text === undefined) {
      this.issue('Cannot read the file', file);
      return undefined;
    }
    const { yaml, yamlLine, body, bodyLine } = splitFrontMatter(text);
    const front = this.frontMatter(yaml, yamlLine, file);
    if (!front) return undefined;
    const rendered = { html: '', heading: undefined as string | undefined };
    this.render(file, body, bodyLine, [], rendered);
    const id = helpTopicId(file);
    return {
      id,
      title: front.title ?? rendered.heading ?? path.posix.basename(id).replace(/-/g, ' '),
      category: front.category,
      order: front.order,
      pages: front.pages ?? [],
      html: rendered.html,
      icon: front.icon,
      tabs: front.tabs ? tabsOf(rendered.html) : undefined,
      file,
    };
  }

  frontMatter(
    yaml: string | undefined,
    firstLine: number,
    file: string,
  ): HelpFrontMatter | undefined {
    if (yaml === undefined || yaml.trim() === '') return {};
    const lines = new LineCounter();
    const doc = parseDocument(yaml, { lineCounter: lines, prettyErrors: false });
    const error = doc.errors[0];
    if (error) {
      const line = lines.linePos(error.pos[0]).line + firstLine - 1;
      this.issue(`Front matter: ${error.message.split('\n')[0] ?? 'invalid YAML'}`, file, line);
      return undefined;
    }
    const parsed = HelpFrontMatter.safeParse(doc.toJS() ?? {});
    if (parsed.success) return parsed.data;
    // Point at the key's line where there is one.
    const keyLine = (key: unknown) => {
      const match = new RegExp(`^${String(key)}\\s*:`, 'm').exec(yaml);
      return match ? yaml.slice(0, match.index).split('\n').length + firstLine - 1 : firstLine;
    };
    for (const problem of parsed.error.issues) {
      const key = problem.code === 'unrecognized_keys' ? problem.keys[0] : problem.path[0];
      const message =
        problem.code === 'unrecognized_keys'
          ? `Unknown key${problem.keys.length > 1 ? 's' : ''} ${problem.keys.map((k) => `"${k}"`).join(', ')}`
          : `${problem.path.join('.')}: ${problem.message}`;
      this.issue(`Front matter: ${message}`, file, keyLine(key));
    }
    return undefined;
  }

  /**
   * Render `body` (from `file`, starting on `firstLine`), replacing include lines with the
   * included file. Each file's Markdown is rendered on its own, so its relative links resolve
   * from where it was written.
   */
  render(
    file: string,
    body: string,
    firstLine: number,
    stack: string[],
    out: { html: string; heading: string | undefined },
  ) {
    const lines = body.split('\n');
    let chunk: string[] = [];
    let fence: string | undefined;
    const flush = () => {
      if (chunk.length === 0) return;
      const env = { file } as RenderEnv & Record<PropertyKey, unknown>;
      const tokens = md.parse(chunk.join('\n'), env);
      if (out.heading === undefined) {
        const h1 = tokens.findIndex((t) => t.type === 'heading_open' && t.tag === 'h1');
        if (h1 >= 0) out.heading = tokens[h1 + 1]?.content;
      }
      out.html += md.renderer.render(tokens, md.options, env);
      chunk = [];
    };
    lines.forEach((line, i) => {
      const opener = FENCE.exec(line)?.[1];
      if (opener && (!fence || opener.startsWith(fence))) fence = fence ? undefined : opener;
      const include = fence ? undefined : INCLUDE.exec(line);
      if (!include) {
        chunk.push(line);
        return;
      }
      flush();
      this.include(file, include[1]!, firstLine + i, stack, out);
    });
    flush();
  }

  include(
    file: string,
    target: string,
    line: number,
    stack: string[],
    out: { html: string; heading: string | undefined },
  ) {
    const resolved = resolveRelative(file, target);
    if (!resolved || !resolved.startsWith(`${HELP_DIR}/`)) {
      this.issue(`!include ${target} is outside the help folder`, file, line);
      return;
    }
    if (!/\.md$/i.test(resolved)) {
      this.issue(`!include ${target}: only Markdown (.md) files can be included`, file, line);
      return;
    }
    const chain = [...stack, file];
    if (chain.includes(resolved)) {
      this.issue(`!include loop: ${[...chain, resolved].join(' → ')}`, file, line);
      return;
    }
    if (chain.length > MAX_INCLUDE_DEPTH) {
      this.issue('!include nests too deeply', file, line);
      return;
    }
    const text = this.read(resolved);
    if (text === undefined) {
      this.issue(`!include ${target}: file not found`, file, line);
      return;
    }
    const { body, bodyLine } = splitFrontMatter(text);
    this.render(resolved, body, bodyLine, chain, out);
  }
}

/** Read and render every help topic under `<root>/help`. */
export function loadHelp(root: string): HelpLoadResult {
  const loader = new HelpLoader(root);
  const topics: Record<string, HelpTopic> = {};
  for (const file of loader.files()) {
    if (isSection(file.slice(HELP_DIR.length + 1))) continue;
    const topic = loader.topic(file);
    if (!topic) continue;
    const existing = topics[topic.id];
    if (existing) {
      loader.issue(`Same topic id "${topic.id}" as ${existing.file}; rename one of them`, file);
      continue;
    }
    topics[topic.id] = topic;
  }
  return { topics, issues: loader.issues };
}
