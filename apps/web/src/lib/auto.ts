import { projectStem, projectTitle, MIN_STEM } from "@openstaff/core";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { COLORS } from "./scope";

/** Folders a terminal sits in that are nobody's project. */
const NOT_PROJECTS = new Set(["desktop", "downloads", "documents", "tmp", "temp", "scratch", "home", "src", "code", "projects", "noproject", "library", "applications", "userdata", "users", "worktrees"]);

/**
 * Makes sure every repository people work in has a project, so time is sorted before anyone
 * sets anything up. A repository joins an existing project when their names agree
 * ("slab-dynasty-mobile" joins "Slab Dynasty"); otherwise it gets a project of its own.
 * Repositories covered by any rule, or whose automatic project was deleted, are left alone.
 */
export async function ensureProjects(orgId: string, repos: (string | null | undefined)[]) {
  const seen = [...new Set(repos.map((r) => r?.trim()).filter((r): r is string => !!r))];
  if (seen.length === 0) return;
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!org) return;
  const projects = await db.select().from(schema.projects).where(eq(schema.projects.orgId, orgId));
  const ids = projects.map((p) => p.id);
  const rules = ids.length ? await db.select().from(schema.rules).where(inArray(schema.rules.projectId, ids)) : [];
  const covered = new Set(rules.filter((r) => r.field === "repo").map((r) => r.match.toLowerCase()));
  const ignored = new Set(org.ignoredRepos.map((r) => r.toLowerCase()));
  // Only the company's projects take new repositories; a person's private ones are theirs to fill.
  const byStem = new Map<string, string>();
  for (const p of projects) {
    if (p.ownerMemberId) continue;
    const stems = [projectStem(p.name), ...rules.filter((r) => r.projectId === p.id && r.field === "repo").map((r) => projectStem(r.match))];
    for (const stem of stems) if (stem.length >= MIN_STEM && !byStem.has(stem)) byStem.set(stem, p.id);
  }
  let made = projects.filter((p) => !p.ownerMemberId).length;
  for (const repo of seen) {
    const key = repo.toLowerCase();
    const stem = projectStem(repo);
    if (covered.has(key) || ignored.has(key) || !stem || NOT_PROJECTS.has(stem)) continue;
    let projectId = stem.length >= MIN_STEM ? byStem.get(stem) : undefined;
    if (!projectId) {
      const [project] = await db
        .insert(schema.projects)
        .values({ orgId, name: projectTitle(repo) || repo, color: COLORS[made++ % COLORS.length], auto: true })
        .returning();
      projectId = project.id;
      if (stem.length >= MIN_STEM) byStem.set(stem, projectId);
    }
    await db.insert(schema.rules).values({ projectId, field: "repo", match: repo });
    covered.add(key);
  }
}

/** Runs `ensureProjects` over everything already recorded for a team. */
export async function ensureProjectsFromHistory(orgId: string) {
  const members = await db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.orgId, orgId));
  const ids = members.map((m) => m.id);
  if (ids.length === 0) return;
  const [a, b, c] = await Promise.all([
    db.selectDistinct({ repo: schema.minutes.repo }).from(schema.minutes).where(inArray(schema.minutes.memberId, ids)),
    db.selectDistinct({ repo: schema.claudeUsage.project }).from(schema.claudeUsage).where(inArray(schema.claudeUsage.memberId, ids)),
    db.selectDistinct({ repo: schema.commits.repo }).from(schema.commits).where(inArray(schema.commits.memberId, ids)),
  ]);
  await ensureProjects(orgId, [...a, ...b, ...c].map((r) => r.repo));
}
