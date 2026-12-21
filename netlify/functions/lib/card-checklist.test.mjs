import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChecklistText, scoreChecklistCandidate, matchChecklistCandidates } from "./card-checklist.mjs";

test("normalizes accents, punctuation, and whitespace", () => {
  assert.equal(normalizeChecklistText("  José  R.  "), "jose r");
});

test("scores matching player, year, maker, and card number with supporting evidence", () => {
  const card = { year: "2026", manufacturer: "Topps", sport: "Baseball", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Chrome" };
  const entry = { id: "catalog-1", year: "2026", manufacturer: "Topps", sport: "Baseball", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Topps Chrome" };
  const result = scoreChecklistCandidate(card, entry);
  assert.ok(result.score >= 70);
  assert.equal(result.hardConflict, false);
  assert.ok(result.evidence.includes("player exact"));
});

test("hard year or card-number conflicts prevent a verified match", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" },
    [{ id: "wrong", year: "2025", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Chrome" }]
  );
  assert.notEqual(result.status, "matched");
  assert.equal(result.verifiedSet, "");
});

test("empty catalog is reported honestly as no catalog match, not card not found", () => {
  const result = matchChecklistCandidates({ player: "Bobby Witt Jr." }, []);
  assert.equal(result.status, "not_found");
  assert.match(result.note, /No checklist catalog records are loaded/);
});

test("ambiguous candidates remain candidates rather than being forced into a match", () => {
  const card = { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" };
  const catalog = [
    { id: "a", year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Topps Chrome" },
    { id: "b", year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Topps Update" },
  ];
  const result = matchChecklistCandidates(card, catalog);
  assert.equal(result.status, "multiple_candidates");
  assert.equal(result.verifiedSet, "");
});


test("card number normalization preserves alphanumeric prefixes", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Yoshinobu Yamamoto", cardNumber: "AA-11" },
    [{ id: "sample", year: "2026", manufacturer: "Topps", player: "Yoshinobu Yamamoto", cardNumber: "AA-11", setName: "Topps Chrome" }]
  );
  assert.equal(result.status, "matched");
  assert.equal(result.candidates[0].cardNumber, "AA-11");
});

test("checklist filename label is not reported as the card's printed name", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Yoshinobu Yamamoto", cardNumber: "AA-11" },
    [{
      id: "all-aces-row",
      year: "2026",
      manufacturer: "Topps",
      player: "Yoshinobu Yamamoto",
      cardNumber: "AA-11",
      setName: "Topps Chrome",
      insertName: "all aces",
      checklistName: "all aces",
    }],
    { minimumCandidateScore: 20, minimumMatchScore: 65 }
  );
  assert.equal(result.status, "matched");
  assert.equal(result.verifiedCardName, "");
  assert.equal(result.candidates[0].cardName, "");
  assert.equal(result.candidates[0].checklistName, "all aces");
});

test("partial player-name evidence cannot confirm a checklist row", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" },
    [{ id: "partial", year: "2026", manufacturer: "Topps", player: "Bobby Witt", cardNumber: "100", setName: "Topps Chrome" }],
    { minimumCandidateScore: 20, minimumMatchScore: 65 }
  );
  assert.notEqual(result.status, "matched");
});

test("exact player and number can confirm a checklist row despite unknown set", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" },
    [{ id: "exact", year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100", setName: "Topps Chrome" }],
    { minimumCandidateScore: 20, minimumMatchScore: 65 }
  );
  assert.equal(result.status, "matched");
  assert.equal(result.verifiedSet, "Topps Chrome");
});

test("candidate with same player but wrong card number cannot verify set", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" },
    [{ id: "wrong-number", year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "101", setName: "Topps Chrome" }],
    { minimumCandidateScore: 20, minimumMatchScore: 65 }
  );
  assert.notEqual(result.status, "matched");
  assert.equal(result.verifiedSet, "");
});

test("candidate with same number but wrong player cannot verify set", () => {
  const result = matchChecklistCandidates(
    { year: "2026", manufacturer: "Topps", player: "Bobby Witt Jr.", cardNumber: "100" },
    [{ id: "wrong-player", year: "2026", manufacturer: "Topps", player: "Julio Rodriguez", cardNumber: "100", setName: "Topps Chrome" }],
    { minimumCandidateScore: 20, minimumMatchScore: 65 }
  );
  assert.notEqual(result.status, "matched");
  assert.equal(result.verifiedSet, "");
});
