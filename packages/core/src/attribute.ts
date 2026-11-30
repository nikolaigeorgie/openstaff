import type { MinuteRecord, VerifiedMinute } from "./types";

/**
 * Sorting time into projects.
 *
 * A project is a set of rules over what was in front during a minute. Rules are applied to raw
 * minutes each time a report is built, so adding or fixing a rule re-sorts past time as well.
 */
export type RuleField = "repo" | "url" | "title" | "site" | "app";

export interface Rule {
  projectId: string;
  field: RuleField;
  /** Text to look for. repo, site and app must be equal; url is a prefix; title is contained. */
  match: string;
  /** Only when this app is in front (used by title rules, e.g. a Slack channel). */
  app?: string | null;
}

/** A correction made by hand for a stretch of one person's time. `toM` is exclusive. */
export interface Assignment {
  fromM: number;
  toM: number;
  projectId: string | null;
}

export interface AttributedMinute extends VerifiedMinute {
  projectId: string | null;
  via: "manual" | "rule" | "name" | "carry" | null;
  /** Other projects Claude was working on in this minute. Shown, never billed twice. */
  background: string[];
}

const ORDER: RuleField[] = ["repo", "url", "title", "site", "app"];
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function matches(rule: Rule, r: MinuteRecord): boolean {
  const want = norm(rule.match);
  if (!want) return false;
  if (rule.app && norm(rule.app) !== norm(r.app)) return false;
  switch (rule.field) {
    case "repo":
      return norm(r.repo) === want;
    case "url": {
      if (!r.domain) return false;
      const url = norm(r.domain) + (r.path ? norm(r.path) : "/");
      return url === want || url.startsWith(want.endsWith("/") ? want : want + "/") || url.startsWith(want + "?");
    }
    case "title":
      return norm(r.title).includes(want);
    case "site": {
      const d = norm(r.domain);
      return d === want || d.endsWith("." + want);
    }
    case "app":
      return norm(r.app) === want;
  }
}

/** Rules in the order they are tried: most specific kind first, then the longest text. */
export function sortRules(rules: Rule[]): Rule[] {
  return [...rules].sort(
    (a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field) || b.match.length - a.match.length,
  );
}

function repoProject(sorted: Rule[], repo: string): string | null {
  const want = norm(repo);
  return sorted.find((r) => r.field === "repo" && norm(r.match) === want)?.projectId ?? null;
}

/** Endings of a repository name that say what kind of thing it is, not which project. */
const KINDS = new Set(["web", "app", "mobile", "api", "site", "frontend", "backend", "server", "client", "ios", "android", "desktop", "monorepo", "www"]);
const DOMAIN_ENDING = /\.(com|gg|io|app|dev|net|org|co|ai|xyz|so|sh|us)$/;

function nameWords(name: string): string[] {
  const words = name.toLowerCase().replace(/\([^)]*\)/g, " ").trim().replace(DOMAIN_ENDING, "").split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && KINDS.has(words[words.length - 1])) words.pop();
  return words;
}

/**
 * What a project is called once the decoration is gone: "slab-dynasty-web", "Slab Dynasty" and
 * "slab_dynasty (staging)" are all "slabdynasty". Used to see that differently written things
 * belong together.
 */
export function projectStem(name: string): string {
  return nameWords(name).join("");
}

/** A readable project name for a repository or folder: "slab-dynasty-web" gives "Slab Dynasty". */
export function projectTitle(name: string): string {
  return nameWords(name).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

/** A stem this short ("api", "web") would turn up inside unrelated words. */
export const MIN_STEM = 5;

export interface ProjectName {
  projectId: string;
  /** From `projectStem`. */
  stem: string;
}

const squash = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The project whose name turns up in any of these texts; the longest name wins. */
function namedIn(names: ProjectName[], texts: (string | null | undefined)[]): string | null {
  const hay = texts.map(squash).filter(Boolean);
  if (hay.length === 0) return null;
  return names.find((n) => hay.some((h) => h.includes(n.stem)))?.projectId ?? null;
}

export function attributeMinutes(
  minutes: VerifiedMinute[],
  rules: Rule[],
  assignments: Assignment[] = [],
  opts: { carryMinutes: number; names?: ProjectName[] } = { carryMinutes: 10 },
): AttributedMinute[] {
  const sorted = sortRules(rules);
  const names = (opts.names ?? []).filter((n) => n.stem.length >= MIN_STEM).sort((a, b) => b.stem.length - a.stem.length);
  const claudeProject = (p: string) => repoProject(sorted, p) ?? namedIn(names, [p]);
  // Later corrections win over earlier ones.
  const manual = [...assignments].reverse();
  const out: AttributedMinute[] = minutes.map((v) => {
    const claude = (v.claudeProjects ?? []).map(claudeProject).filter((p): p is string => !!p);
    let projectId: string | null = null;
    let via: AttributedMinute["via"] = null;
    const fixed = manual.find((a) => v.m >= a.fromM && v.m < a.toM);
    if (fixed) {
      projectId = fixed.projectId;
      via = "manual";
    } else {
      projectId = sorted.find((rule) => matches(rule, v))?.projectId ?? null;
      if (projectId) via = "rule";
      // No rule: a project's name in the folder, the page address or the window title is enough.
      if (!projectId) {
        projectId = namedIn(names, [v.repo, v.domain ? v.domain + (v.path ?? "") : null, v.title]);
        if (projectId) via = "name";
      }
      // Nothing in front decides it: go by what Claude was doing for them, then by a commit.
      if (!projectId) {
        projectId = claude[0] ?? null;
        for (const repo of v.commitRepos ?? []) projectId ??= claudeProject(repo);
        if (projectId) via = "rule";
      }
    }
    return { ...v, projectId, via, background: [...new Set(claude)].filter((p) => p !== projectId) };
  });

  // A short detour between two stretches of the same project belongs to that project.
  let prev: AttributedMinute | null = null;
  let gap: AttributedMinute[] = [];
  for (const v of out) {
    if (!v.verified) continue;
    if (v.via === null) {
      gap.push(v);
      continue;
    }
    if (
      prev && gap.length > 0 && gap.length <= opts.carryMinutes &&
      prev.projectId && prev.projectId === v.projectId && v.m - prev.m <= opts.carryMinutes * 3
    ) {
      for (const g of gap) {
        g.projectId = v.projectId;
        g.via = "carry";
        g.background = g.background.filter((p) => p !== v.projectId);
      }
    }
    prev = v;
    gap = [];
  }
  return out;
}

export interface ContextKey {
  /** The rule that would catch this kind of time. */
  field: RuleField;
  match: string;
  app: string | null;
  /** How to show it to a person, e.g. "Slack · #general". */
  label: string;
  /** A broader rule that would also catch it, e.g. everything in one Slack workspace. */
  wider?: { match: string; label: string };
}

const SEPARATORS = [" — ", " – ", " - ", " | "];

function titleParts(title: string): string[] {
  let parts = [title];
  for (const sep of SEPARATORS) parts = parts.flatMap((p) => p.split(sep));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * What a minute was about, as the single most telling thing we know: the repo, else the site,
 * else the window (a Slack channel, a document, a call), else just the app.
 */
export function contextKey(r: MinuteRecord): ContextKey | null {
  const app = r.app?.trim() || null;
  if (r.repo) return { field: "repo", match: r.repo, app: null, label: r.repo };
  if (r.domain) return { field: "site", match: r.domain, app: null, label: r.domain };
  if (app && r.title) {
    // Unread counters ("35 new items", "(3)") change all day and say nothing about the work.
    const parts = titleParts(r.title.replace(/^\(\d+\)\s*/, "")).filter((p) => norm(p) !== norm(app) && !/^\d+ new items?$/i.test(p));
    if (norm(app) === "slack" && parts.length > 0) {
      const kind = parts[0].match(/\((channel|dm|private channel|thread)\)$/i)?.[1].toLowerCase();
      const channel = parts[0].replace(/^[*!•\s]+/, "").replace(/\s*\((channel|dm|private channel|thread)\)$/i, "");
      const workspace = parts.length > 1 ? parts[parts.length - 1] : null;
      const shown = kind === "dm" || /^[#@]/.test(channel) ? channel : `#${channel}`;
      return {
        field: "title", match: parts[0], app,
        label: `Slack · ${shown}${workspace ? ` (${workspace})` : ""}`,
        wider: workspace ? { match: `- ${workspace}`, label: `everything in the ${workspace} Slack` } : undefined,
      };
    }
    // Editors and most document apps put the workspace or document last.
    const subject = parts[parts.length - 1];
    if (subject && subject.length <= 80) return { field: "title", match: subject, app, label: `${app} · ${subject}` };
  }
  if (app) return { field: "app", match: app, app: null, label: app };
  const claude = r.claudeProjects?.[0];
  if (claude) return { field: "repo", match: claude, app: null, label: claude };
  return null;
}
