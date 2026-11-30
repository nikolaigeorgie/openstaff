import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface Status {
  connected: boolean;
  member: string | null;
  org: string | null;
  todayMinutes: number;
  today: Today | null;
  paused: boolean;
  server: string;
  version: string;
  error: string | null;
  titles: boolean;
  claudeFound: boolean;
  assist: boolean;
  assistNote: string | null;
}

interface Today {
  split?: { typing: number; reading: number; claude: number; calls: number };
  projects?: { name: string; color: string | null; minutes: number; own: boolean }[];
  things?: { label: string; minutes: number }[];
  now?: { label: string | null; project: string | null } | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;

const short = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`);

function el(tag: string, cls: string, text?: string) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderToday(s: Status) {
  const t = s.today;
  const split = t?.split;
  const parts = split
    ? ([["typing", split.typing], ["reading", split.reading], ["waiting on Claude", split.claude], ["on calls", split.calls]] as const).filter(([, n]) => n > 0)
    : [];
  $("split").hidden = parts.length === 0;
  $("split").replaceChildren(...parts.map(([name, n]) => el("span", "", `${short(n)} ${name}`)));

  const now = s.paused ? null : t?.now;
  $("now").hidden = !now?.label;
  $("now").replaceChildren();
  if (now?.label) {
    $("now").append(el("span", "muted", "Now  "), el("span", "", now.label));
    $("now").append(el("span", now.project ? "tag" : "tag none", now.project ?? "not sorted"));
  }

  const projects = t?.projects ?? [];
  const max = Math.max(1, ...projects.map((p) => p.minutes));
  $("projects-block").hidden = projects.length === 0;
  $("projects").replaceChildren(
    ...projects.map((p) => {
      const li = el("li", p.color ? "" : "unsorted");
      const head = el("div", "line");
      const name = el("span", "name");
      const dot = el("i", "dot");
      if (p.color) dot.style.background = p.color;
      name.append(dot, el("span", "", p.own ? `${p.name} (yours)` : p.name));
      head.append(name, el("span", "time", short(p.minutes)));
      const bar = el("div", "bar");
      const fill = el("div", "");
      fill.style.width = `${(p.minutes * 100) / max}%`;
      if (p.color) fill.style.background = p.color;
      bar.append(fill);
      li.append(head, bar);
      return li;
    }),
  );

  const things = t?.things ?? [];
  $("things-block").hidden = things.length === 0;
  $("things").replaceChildren(
    ...things.map((x) => {
      const li = el("li", "line");
      const name = el("span", "name", x.label);
      name.title = x.label;
      li.append(name, el("span", "time", short(x.minutes)));
      return li;
    }),
  );
  $("empty").hidden = projects.length > 0 || s.todayMinutes > 0;
}

let current: Status | null = null;
let localError: string | null = null;

function render(s: Status) {
  current = s;
  $("setup").hidden = s.connected;
  $("main").hidden = !s.connected;
  $("org").textContent = s.connected ? (s.org ?? "") : "";
  $("hello").textContent = s.member ?? "Open Staff";
  $("pill").classList.toggle("paused", s.paused);
  $("pill-text").textContent = s.paused ? "Paused" : "Recording";
  renderToday(s);
  $("today").textContent = hm(s.todayMinutes);
  $("state").textContent = s.paused ? "Paused. Time is not being counted." : "counted today";
  $("today").parentElement!.classList.toggle("paused", s.paused);
  $("pause").textContent = s.paused ? "Resume tracking" : "Pause for private time";
  $("version").textContent = `Version ${s.version}`;
  $("titles").hidden = s.titles;
  $("assist-row").hidden = !s.claudeFound;
  $<HTMLInputElement>("assist").checked = s.assist;
  $("assist-note").hidden = !s.assist || !s.assistNote;
  $("assist-note").textContent = s.assistNote ?? "";
  const server = $<HTMLInputElement>("server");
  if (!server.value) server.value = s.server;
  const error = localError ?? s.error;
  $("error").hidden = !error;
  $("error").textContent = error ?? "";
}

$("connect").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $<HTMLButtonElement>("connect-btn");
  button.disabled = true;
  button.textContent = "Connecting…";
  localError = null;
  try {
    render(
      await invoke<Status>("connect", {
        code: $<HTMLInputElement>("code").value,
        server: $<HTMLInputElement>("server").value,
      }),
    );
  } catch (e) {
    localError = String(e);
    if (current) render(current);
  } finally {
    button.disabled = false;
    button.textContent = "Connect";
  }
});

$("pause").addEventListener("click", () => {
  if (current) void invoke("set_paused", { paused: !current.paused });
});

$("allow-titles").addEventListener("click", () => void invoke("allow_titles"));
$("assist").addEventListener("change", (event) => {
  void invoke("set_assist", { on: (event.target as HTMLInputElement).checked });
});
// The permission is granted in System Settings, so look again when the window comes back.
window.addEventListener("focus", () => void invoke<Status>("get_status").then(render));

$("mine").addEventListener("click", async () => {
  localError = null;
  try {
    await invoke("open_my_page");
  } catch (e) {
    localError = String(e);
  }
  if (current) render(current);
});

void listen<Status>("status", (event) => render(event.payload));
void invoke<Status>("get_status").then(render);
