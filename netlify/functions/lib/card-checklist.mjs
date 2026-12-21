/**
 * DoerfDugout checklist matching primitives.
 *
 * This module is intentionally independent of photo processing, listing generation,
 * saving, and publishing. It matches extracted card facts against catalog entries;
 * it does not claim that an absent catalog entry means the card does not exist.
 */

export function normalizeChecklistText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function field(value) {
  return normalizeChecklistText(value);
}

function same(a, b) {
  const left = field(a);
  const right = field(b);
  return Boolean(left && right && left === right);
}

function contains(a, b) {
  const left = field(a);
  const right = field(b);
  return Boolean(left && right && (left.includes(right) || right.includes(left)));
}

/**
 * Scores one catalog row against extracted card facts.
 * Catalog entries should include year, manufacturer, sport, player, cardNumber,
 * setName, insertName, parallelName, and optional aliases.
 */
export function scoreChecklistCandidate(card = {}, entry = {}) {
  let score = 0;
  const evidence = [];
  const conflicts = [];

  const compare = (key, weight, label, strict = false) => {
    const a = card[key];
    const b = entry[key];
    if (!a || !b) return;
    if (same(a, b)) {
      score += weight;
      evidence.push(label + " exact");
    } else if (!strict && contains(a, b)) {
      score += Math.round(weight * 0.45);
      evidence.push(label + " partial");
    } else {
      conflicts.push(label + " mismatch");
    }
  };

  compare("year", 18, "year", true);
  compare("manufacturer", 12, "manufacturer", true);
  compare("sport", 5, "sport");
  compare("player", 25, "player");
  compare("cardNumber", 25, "card number", true);
  compare("setName", 10, "set");
  compare("insertName", 15, "insert");
  compare("parallelName", 8, "parallel");

  if (Array.isArray(entry.aliases)) {
    const cardSet = field(card.setName);
    const aliases = entry.aliases.map(field).filter(Boolean);
    if (cardSet && aliases.includes(cardSet)) {
      score += 10;
      evidence.push("set alias exact");
    }
  }

  // A hard year/manufacturer/card-number conflict should prevent a catalog row
  // from being presented as a confident match, even if player names overlap.
  const hardConflict = conflicts.some(item =>
    item === "year mismatch" ||
    item === "manufacturer mismatch" ||
    item === "card number mismatch" ||
    item === "player mismatch"
  );

  return {
    entryId: String(entry.id ?? ""),
    score: Math.max(0, Math.min(100, score)),
    evidence,
    conflicts,
    hardConflict,
  };
}

/**
 * Rank known catalog entries. "matched" requires strong corroboration and no
 * hard conflicts; otherwise the result remains a candidate, not a claim.
 */
export function matchChecklistCandidates(card = {}, catalog = [], options = {}) {
  const minimumCandidateScore = Number(options.minimumCandidateScore ?? 25);
  const minimumMatchScore = Number(options.minimumMatchScore ?? 70);
  const ranked = catalog
    .filter(entry => entry && typeof entry === "object")
    .map(entry => ({ entry, ...scoreChecklistCandidate(card, entry) }))
    .filter(result => result.score >= minimumCandidateScore)
    .sort((a, b) => b.score - a.score);

  const candidates = ranked.slice(0, 5).map(({ entry, score, evidence, conflicts }) => ({
    id: String(entry.id ?? ""),
    year: entry.year ?? "",
    manufacturer: entry.manufacturer ?? "",
    set: entry.setName ?? "",
    cardName: entry.cardName ?? "",
    checklistName: entry.checklistName ?? "",
    cardNumber: entry.cardNumber ?? "",
    parallel: entry.parallelName ?? "",
    score,
    evidence,
    conflicts,
    source: entry.source ?? "",
  }));

  const top = ranked[0];
  const second = ranked[1];
  const clearLead = !second || top.score - second.score >= 15;
  const topEvidence = top?.evidence || [];
  const exactPlayer = topEvidence.includes("player exact");
  const exactCardNumber = topEvidence.includes("card number exact");
  const playerMismatch = top?.conflicts?.includes("player mismatch");
  const numberMismatch = top?.conflicts?.includes("card number mismatch");
  const playerRequired = Boolean(card.player);
  const numberRequired = Boolean(card.cardNumber);
  // External catalog rows are only confirmed when every supplied identity key
  // agrees exactly. A fuzzy player-only hit must remain a candidate.
  const identityKeysAgree = (!playerRequired || (exactPlayer && !playerMismatch)) && (!numberRequired || (exactCardNumber && !numberMismatch));
  const matched = Boolean(top && !top.hardConflict && identityKeysAgree && top.score >= minimumMatchScore && clearLead);

  return {
    status: matched ? "matched" : candidates.length ? "multiple_candidates" : "not_found",
    verifiedSet: matched ? String(top.entry.setName ?? "") : "",
    verifiedCardName: matched ? String(top.entry.cardName ?? "") : "",
    candidates,
    note: catalog.length
      ? "Matched against available catalog records only; a missing match is not proof the card or set does not exist."
      : "No checklist catalog records are loaded. Identification must use fallback research or remain uncertain.",
  };
}
