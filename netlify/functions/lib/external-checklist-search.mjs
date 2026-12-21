import { getStore } from "@netlify/blobs";
import { matchChecklistCandidates } from "./card-checklist.mjs";

const REPO_TREE = "https://api.github.com/repos/cardtechie/open-checklist-project/git/trees/main?recursive=1";
const RAW_ROOT = "https://raw.githubusercontent.com/cardtechie/open-checklist-project/main/";
const SOURCE_ROOT = "https://github.com/cardtechie/open-checklist-project/tree/main/";
const MAX_FILES = 24;
const MAX_FILES_WITH_NUMBER = 80;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function norm(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function pathTokens(value) {
  return norm(value).split(" ").filter(token => token.length > 2);
}

export function selectChecklistPaths(paths, card = {}, limit = MAX_FILES) {
  const setTokens = pathTokens(card.set || card.setName);
  const insertTokens = pathTokens(card.insert || card.insertName);
  const meaningfulSetTokens = setTokens.filter(token => !["topps", "bowman", "chrome", "baseball", "series", "update", "base"].includes(token));
  const meaningfulInsertTokens = insertTokens.filter(token => !["topps", "bowman", "chrome", "baseball", "series", "update", "base", "insert"].includes(token));
  const scored = paths.map(path => {
    const lower = norm(path.replace(/\.ya?ml$/i, ""));
    const folder = path.split("/")[2] || "";
    const file = path.split("/").at(-1) || "";
    let score = 0;
    for (const token of meaningfulSetTokens) if (lower.includes(token)) score += 8;
    for (const token of meaningfulInsertTokens) if (norm(file).includes(token)) score += 12;
    if (/\/checklists\/base\.ya?ml$/i.test(path)) score += 2;
    return { path, folder, score };
  });
  const hasSetClue = meaningfulSetTokens.length > 0;
  const hasInsertClue = meaningfulInsertTokens.length > 0;
  if (hasSetClue || hasInsertClue) {
    return scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit).map(item => item.path);
  }

  // With no reliable set/insert clue, avoid taking the first alphabetic
  // 24 files from a single product. Spread a small sample across product
  // families, then fill any remaining slots deterministically.
  const groups = new Map();
  for (const item of scored.sort((a, b) => a.path.localeCompare(b.path))) {
    if (!groups.has(item.folder)) groups.set(item.folder, []);
    groups.get(item.folder).push(item);
  }
  const selected = [];
  const groupLists = [...groups.values()];
  for (let depth = 0; selected.length < limit; depth++) {
    let added = false;
    for (const group of groupLists) {
      if (group[depth] && selected.length < limit) {
        selected.push(group[depth].path);
        added = true;
      }
    }
    if (!added) break;
  }
  return selected;
}

export function extractChecklistRows(yaml, path) {
  // Parse the project's repeated checklist entry blocks. Capture the first
  // player-like entity and a separate team entity; tolerate YAML quoting.
  const rows = [];
  const blocks = String(yaml).split(/(?=^[-] number: )/m);
  const parts = path.split("/");
  const productFolder = parts[parts.indexOf("baseball") + 1] || "";
  const fileName = parts.at(-1)?.replace(/\.ya?ml$/i, "") || "";
  const setName = productFolder.replace(/^\d{4}(?:-\d{2})?-/, "").replace(/-/g, " ").trim();
  const checklistName = fileName.replace(/-/g, " ").trim();
  // File names describe checklist buckets, not necessarily printed card inserts.
  // Keep the label as source metadata and never score it as card-level evidence.
  const year = (path.match(/(?:^|\/)(\d{4})(?:-\d{2})?-/) || [])[1] || "";
  for (const block of blocks) {
    const number = block.match(/^[-] number:\s*['"]?([^\r\n'"]+)/m)?.[1]?.trim() || "";
    // Pair role/name fields inside each entity record instead of collecting
    // independent arrays (which can shift when optional YAML fields appear).
    const entities = [...block.matchAll(/^\s{6,}-\s+role:\s*['"]?([^\r\n'"]+)\s*\r?\n((?:^\s{8,}[^\r\n]*\r?\n?)*)/gm)];
    let player = "";
    let team = "";
    for (const entity of entities) {
      const role = entity[1].trim().toLowerCase();
      const name = entity[2].match(/^\s{8,}name:\s*['"]?([^\r\n'"]+)/m)?.[1]?.trim() || "";
      if (!name) continue;
      if (role === "player" && !player) player = name;
      if (role === "team" && !team) team = name;
    }
    // Fall back only for legacy role-free records; don't mistake a team,
    // coach, or other named subject for the player when roles are present.
    if (!entities.length) {
      const names = [...block.matchAll(/^\s{6,}name:\s*['"]?([^\r\n'"]+)/gm)].map(match => match[1].trim());
      player = names[0] || "";
      team = names[1] || "";
    }
    if (!number && !player) continue;
    rows.push({
      id: path + "#" + number,
      year,
      manufacturer: /topps/i.test(path) ? "Topps" : /bowman/i.test(path) ? "Bowman" : "",
      sport: "Baseball",
      player,
      cardNumber: number,
      setName,
      // A filename category is not proof of the card's printed insert.
      insertName: "",
      checklistName,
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
  const maker = norm(card.manufacturer || "");
  const player = norm(card.player || card.cardName);
  const number = norm(card.cardNumber || card.number);
  if (!year || !maker || (!player && !number)) {
    return { status: "not_checked", source: "Open Checklist Project", candidates: [], note: "Need a readable year, explicit manufacturer, and player or card number to search checklist entries." };
  }

  // Cache results by both identity and search clues: set/insert clues alter
  // which bounded source files are fetched, so they must not share a cache key.
  const setClue = norm(card.set || card.setName);
  const insertClue = norm(card.insert || card.insertName);
  const cacheKey = "search-" + [year, maker, player, number, setClue, insertClue].join("-").replace(/[^a-z0-9-]/g, "").slice(0, 220);
  const store = getStore("doerfdugout-checklists");
  const cached = await store.get(cacheKey, { type: "json" });
  if (cached?.savedAt && Date.now() - Date.parse(cached.savedAt) < CACHE_TTL_MS) return cached.result;

  try {
    const paths = await getTree();
    const makerToken = maker ? maker.replace(/\s+/g, "-") : "";
    const yearPaths = paths.filter(path => path.includes("/" + year + "-") && (!makerToken || path.toLowerCase().includes(makerToken)));
    // Checklist card names are usually in file contents, not filenames.
    // Avoid filename-based player/card filtering, which misses most entries.
    // Inspect a bounded sample of year/product files concurrently.
    // Sort paths deterministically by product folder and checklist filename.
    // This still represents a bounded sample, not exhaustive checklist coverage.
    const searchLimit = number ? MAX_FILES_WITH_NUMBER : MAX_FILES;
    const selected = selectChecklistPaths(yearPaths, card, searchLimit);
    const fetched = await Promise.all(selected.map(async path => {
      try {
        const response = await fetch(RAW_ROOT + path, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return [];
        return extractChecklistRows(await response.text(), path);
      } catch { return []; }
    }));
    const rows = fetched.flat();
    const matched = matchChecklistCandidates({
      year, manufacturer: card.manufacturer, sport: "Baseball",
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
      note: matched.note + " External source coverage is incomplete; the search checks up to " + searchLimit + " relevant checklist files.",
    };
    await store.setJSON(cacheKey, { savedAt: new Date().toISOString(), result });
    return result;
  } catch (error) {
    return { status: "not_checked", source: "Open Checklist Project", candidates: [], note: "External checklist search failed or was unavailable; keep the card identity unconfirmed." };
  }
}
