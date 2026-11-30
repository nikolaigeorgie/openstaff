import { dayOfMinute } from "@openstaff/core";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Member, Org } from "./auth";
import { dayReport, thingLabel, worked } from "./report";

/**
 * What the tray app shows: today's counted time for this person, split by project and by what
 * was open. It is their own computer asking, so their private projects are named.
 */
export async function todaySummary(member: Member, org: Org) {
  const nowM = Math.floor(Date.now() / 60_000);
  const day = dayOfMinute(nowM, org.timezone);
  const [report, projects] = await Promise.all([
    dayReport(member, org, day, true),
    db.select().from(schema.projects).where(eq(schema.projects.orgId, org.id)),
  ]);
  const known = new Map(projects.filter((p) => p.ownerMemberId === null || p.ownerMemberId === member.id).map((p) => [p.id, p]));
  const perProject = new Map<string, number>();
  const perThing = new Map<string, number>();
  for (const v of report.minutes) {
    if (!worked(v)) continue;
    const key = v.projectId && known.has(v.projectId) ? v.projectId : "";
    perProject.set(key, (perProject.get(key) ?? 0) + 1);
    const label = thingLabel(v);
    if (label) perThing.set(label, (perThing.get(label) ?? 0) + 1);
  }
  const last = report.minutes[report.minutes.length - 1];
  const recent = last && nowM - last.m <= 3 && worked(last) ? last : null;
  const t = report.totals;
  return {
    day,
    verifiedMinutes: t.verifiedMinutes,
    claudePrompts: t.claudePrompts,
    commits: t.commits,
    member: member.name,
    org: org.name,
    split: { typing: t.activeMinutes, reading: t.graceMinutes, claude: t.claudeMinutes, calls: t.meetingMinutes },
    projects: [...perProject.entries()]
      .sort((a, b) => (a[0] === "" ? 1 : b[0] === "" ? -1 : b[1] - a[1]))
      .map(([id, minutes]) => {
        const p = known.get(id);
        return { name: p?.name ?? "Not sorted yet", color: p?.color ?? null, minutes, own: !!p?.ownerMemberId };
      }),
    things: [...perThing.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, minutes]) => ({ label, minutes })),
    now: recent
      ? { label: thingLabel(recent), project: recent.projectId ? (known.get(recent.projectId)?.name ?? null) : null }
      : null,
  };
}
