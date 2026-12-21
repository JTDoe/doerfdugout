import { getStore } from "@netlify/blobs";
import { matchChecklistCandidates } from "./card-checklist.mjs";

const REPO_TREE = "https://api.github.com/repos/cardtechie/open-checklist-project/git/trees/main?recursive=1";
const RAW_ROOT = "https://raw.githubusercontent.com/cardtechie/open-checklist-project/main/";
const SOURCE_ROOT = "https://github.com/cardtechie/open-checklist-project/tree/main/";
const MAX_FILES = 8;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function norm(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function extractChecklistRows(yaml, path) {
  // This handles the public Open Checklist Project's simple checklist-entry
  // structure without adding a YAML dependency to the app's deploy bundle.
  const rows = [];
  const blocks = String(yaml).split(/(?=^[-] number: )/m);
  const setName = path.split("/").slice(-2, -1)[0].replace(/^\d{4}(?:-\d{2})?-/, "").replace(/-/g, " ");
  for (const block of blocks) {
    const number = block.match(/^[-] number:\s*['"]?([^\r\n'"]+)/m)?.[1]?.trim() || "";
    const player = block.match(/^\s{6}name:\s*([^\r\n]+)/m)?.[1]?.trim() || "";
    const team = block.match(/^\s{6}name:\s*([^\r\n]+)/gm)?.[2]?.trim() || "";
    if (!number && !player) continue;
    rows.push({
      id: path + "#" + number,
      year: (path.match(/(?:^|\/)(\d{4})(?:-\d{2})?-/) || [])[1] || "",
      manufacturer: /topps/i.test(path) ? "Topps" : /bowman/i.test(path) ? "Bowman" : "",
      sport: "Baseball",
      player,
      cardNumber: number,
      setName,
      insertName: setName,
      team,
      source: SOURCE_ROOT + path,
    });
  }
  return rows;
}

async function fetchJson(url, timeout = 9000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { "User-Agent": "DoerfDugout-card-checklist/1.0", Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error("Checklist source HTTP " + response.status);
  return response.json();
}

async function getTree() {
  const store = getStore("doerfdugout-checklists");
  const cached = await store.get("open-checklist-tree", { type: "json" });
  if (cached?.savedAt && Date.now() - Date.parse(cached.savedAt) < CACHE_TTL_MS && Array.isArray(cached.paths)) return cached.paths;
  const data = await fetchJson(REPO_TREE);
  const paths = (data.tree || []).filter(item => item.type === "blob" && /data\/baseball\/.+\/checklists\/.+\.ya?ml$/i.test(item.path)).map(item => item.path);
  await store.setJSON("open-checklist-tree", { savedAt: new Date().toISOString(), paths });
  return paths;
}

export async function searchExternalChecklist(card = {}) {
  const year = String(card.year || "").match(/\d{4}/)?.[0] || "";
  const maker = norm(card.manufacturer || "Topps");
  const player = norm(card.player || card.cardName);
  const number = norm(card.cardNumber || card.number);
  if (!year || (!player && !number)) {
    return { status: "not_checked", source: "Open Checklist Project", candidates: [], note: "Need a readable year plus player or card number to search checklist entries." };
  }

  const cacheKey = "search-" + [year, maker, player, number].join("-").replace(/[^a-z0-9-]/g, "").slice(0, 180);
  const store = getStore("doerfdugout-checklists");
  const cached = await store.get(cacheKey, { type: "json" });
  if (cached?.savedAt && Date.now() - Date.parse(cached.savedAt) < CACHE_TTL_MS) return cached.result;

  try {
    const paths = await getTree();
    const yearPaths = paths.filter(path => path.includes("/" + year + "-") && path.toLowerCase().includes(maker === "bowman" ? "bowman" : "topps"));
    const prioritized = yearPaths.filter(path => number && path.toLowerCase().includes(number.replace(/\s/g, "")) || player && path.toLowerCase().includes(player.split(" ")[0]))
      .slice(0, MAX_FILES);
    const selected = (prioritized.length ? prioritized : yearPaths).slice(0, MAX_FILES);
    const rows = [];
    for (const path of selected) {
      try {
        const response = await fetch(RAW_ROOT + path, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) continue;
        rows.push(...extractChecklistRows(await response.text(), path));
      } catch {}
    }
    const matched = matchChecklistCandidates({
      year, manufacturer: card.manufacturer || "Topps", sport: "Baseball",
      player: card.player || card.cardName, cardNumber: card.cardNumber || card.number,
      setName: card.set, insertName: card.insert, parallelName: card.parallel,
    }, rows, { minimumCandidateScore: 20, minimumMatchScore: 65 });
    const result = {
      status: matched.status,
      source: "Open Checklist Project",
      sourceUrl: "https://github.com/cardtechie/open-checklist-project",
      candidates: matched.candidates,
      verifiedSet: matched.verifiedSet,
      verifiedCardName: matched.verifiedCardName,
      note: matched.note + " External source coverage is incomplete; the search checks up to " + MAX_FILES + " relevant checklist files.",
    };
    await store.setJSON(cacheKey, { savedAt: new Date().toISOString(), result });
    return result;
  } catch (error) {
    return { status: "not_checked", source: "Open Checklist Project", candidates: [], note: "External checklist search failed or was unavailable; keep the card identity unconfirmed." };
  }
}
