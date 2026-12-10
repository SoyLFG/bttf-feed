import fs from "node:fs";
import path from "node:path";

const cleanAscii = (s = "") =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .trim();

const toYmdUtc = (d) => {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${m}${dy}`;
};

const nowMs = Date.now();
const nowSec = Math.floor(nowMs / 1000);
// Ventana amplia en UTC (-30h .. +68h) para cubrir [ayer..+2d] en cualquier huso horario
const winStartSec = nowSec - 30 * 3600;
const winEndSec = nowSec + 68 * 3600;

const dateKeys = [-1, 0, 1, 2, 3].map((off) => {
  const d = new Date(nowMs + off * 86400000);
  return toYmdUtc(d);
});

async function fetchJson(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: { "User-Agent": "OutatimeDeskBuddy-Feed/1.0" }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchEspnLeague(sportPath, tag) {
  const seen = new Set();
  const out = [];
  const pages = await Promise.all(
    dateKeys.map((ymd) =>
      fetchJson(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/scoreboard?dates=${ymd}`)
    )
  );

  for (const j of pages) {
    if (!j || !Array.isArray(j.events)) continue;
    for (const ev of j.events) {
      if (!ev.id || seen.has(ev.id)) continue;
      const tSec = Math.floor(new Date(ev.date).getTime() / 1000);
      if (!Number.isFinite(tSec) || tSec < winStartSec || tSec > winEndSec) continue;

      const comp = ev.competitions?.[0];
      if (!comp || !comp.competitors || comp.competitors.length < 2) continue;
      seen.add(ev.id);

      const c0 = comp.competitors[0];
      const c1 = comp.competitors[1];
      const st = ev.status?.type;
      const state = st?.state || "pre";
      const live = state === "in" ? 1 : 0;
      const post = state === "post";

      const n0 = cleanAscii(c0.team?.shortDisplayName || c0.team?.abbreviation || "").slice(0, 12);
      const n1 = cleanAscii(c1.team?.shortDisplayName || c1.team?.abbreviation || "").slice(0, 12);
      const score = state === "pre" ? "" : `${c0.score ?? 0}-${c1.score ?? 0}`.slice(0, 8);
      const stTxt = live
        ? cleanAscii(st?.shortDetail || "LIVE").slice(0, 12)
        : (post ? "FIN" : "");

      out.push({ l: tag, m: `${n0} vs ${n1}`, s: score, t: tSec, lv: live, st: stTxt, _post: post });
    }
  }
  return out;
}

async function fetchF1Next() {
  const j = await fetchJson("https://api.jolpi.ca/ergast/f1/current/next.json");
  const race = j?.MRData?.RaceTable?.Races?.[0];
  if (!race) return [];
  const iso = `${race.date}T${race.time || "12:00:00Z"}`;
  const tSec = Math.floor(new Date(iso).getTime() / 1000);
  if (!Number.isFinite(tSec) || tSec < winStartSec || tSec > winEndSec) return [];

  const title = cleanAscii((race.raceName || "F1 GP").replace("Grand Prix", "GP")).slice(0, 22);
  const post = tSec < nowSec - 7200;
  return [{ l: "F1", m: title, s: `R${race.round || ""}`, t: tSec, lv: 0, st: post ? "FIN" : "", _post: post }];
}

function pickBalanced(items, maxTotal, maxPost = 3) {
  const live = items.filter((x) => x.lv === 1).sort((a, b) => a.t - b.t);
  const upcoming = items.filter((x) => x.lv === 0 && !x._post).sort((a, b) => a.t - b.t);
  const finished = items.filter((x) => x.lv === 0 && x._post).sort((a, b) => b.t - a.t);

  const picked = [];
  for (const x of live) if (picked.length < maxTotal) picked.push(x);
  for (const x of upcoming) if (picked.length < maxTotal) picked.push(x);
  let postCnt = 0;
  for (const x of finished) {
    if (picked.length >= maxTotal || postCnt >= maxPost) break;
    picked.push(x);
    postCnt++;
  }
  return picked.map(({ _post, ...rest }) => rest);
}

async function main() {
  const [arg1, argCopaLpf, argCopa, lib, sud, ucl, esp, eng, nba, f1, wc, wcq, ca] = await Promise.all([
    fetchEspnLeague("soccer/arg.1", "ARG"),
    fetchEspnLeague("soccer/arg.copa_lpf", "ARG"),
    fetchEspnLeague("soccer/arg.copa", "ARG"),
    fetchEspnLeague("soccer/conmebol.libertadores", "LIB"),
    fetchEspnLeague("soccer/conmebol.sudamericana", "SUD"),
    fetchEspnLeague("soccer/uefa.champions", "UCL"),
    fetchEspnLeague("soccer/esp.1", "ESP"),
    fetchEspnLeague("soccer/eng.1", "ENG"),
    fetchEspnLeague("basketball/nba", "NBA"),
    fetchF1Next(),
    fetchEspnLeague("soccer/fifa.world", "SEL"),
    fetchEspnLeague("soccer/fifa.worldq.conmebol", "SEL"),
    fetchEspnLeague("soccer/conmebol.america", "SEL")
  ]);

  const dedup = (arr) => {
    const map = new Map();
    for (const item of arr) map.set(`${item.l}:${item.m}:${item.t}`, item);
    return [...map.values()];
  };

  const games = [
    ...pickBalanced(dedup([...arg1, ...argCopaLpf, ...argCopa]), 8, 3),
    ...pickBalanced(dedup([...lib, ...sud]), 6, 2),
    ...pickBalanced(dedup([...ucl, ...esp, ...eng]), 9, 3),
    ...pickBalanced(dedup([...nba]), 6, 2),
    ...pickBalanced(dedup([...f1]), 2, 1),
    ...pickBalanced(dedup([...wc, ...wcq, ...ca]), 4, 1)
  ];

  const payload = { v: 1, upd: nowSec, g: games };
  const jsonStr = JSON.stringify(payload);

  fs.mkdirSync("public", { recursive: true });
  fs.writeFileSync(path.join("public", "today.json"), jsonStr, "utf8");
  fs.writeFileSync(
    path.join("public", "index.html"),
    `<!doctype html><meta charset="utf-8"><title>BTTF Sports Almanac Feed</title><body style="background:#0b0d12;color:#00e5ff;font-family:monospace;padding:24px"><h3>GRAYS SPORTS ALMANAC FEED</h3><p>Partidos activos: ${games.length} | Peso: ${jsonStr.length} bytes</p><p><a href="./today.json" style="color:#39ff14">Ver today.json</a></p></body>`,
    "utf8"
  );

  console.log(`Generado today.json: ${games.length} eventos, ${jsonStr.length} bytes.`);
}

main();
