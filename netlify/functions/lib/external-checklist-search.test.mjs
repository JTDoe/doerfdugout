import test from "node:test";
import assert from "node:assert/strict";
import { extractChecklistRows } from "./external-checklist-search.mjs";

test("parses checklist row number, player and team entities, and product metadata", () => {
  const yaml = `- number: AA-11
  uuid: sample-uuid
  subjects:
  - entities:
      - role: player
        name: Yoshinobu Yamamoto
      - role: team
        name: Los Angeles Dodgers
`;
  const rows = extractChecklistRows(
    yaml,
    "data/baseball/2026-topps-chrome/checklists/all-aces.yaml"
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].year, "2026");
  assert.equal(rows[0].manufacturer, "Topps");
  assert.equal(rows[0].player, "Yoshinobu Yamamoto");
  assert.equal(rows[0].team, "Los Angeles Dodgers");
  assert.equal(rows[0].cardNumber, "AA-11");
  assert.equal(rows[0].setName, "topps chrome");
  assert.equal(rows[0].insertName, "all aces");
  assert.match(rows[0].source, /all-aces\.yaml#?$/);
});

test("does not invent player or card number for an empty checklist block", () => {
  const rows = extractChecklistRows(
    "- number: \n  uuid: empty\n",
    "data/baseball/2026-topps-update/checklists/sample.yaml"
  );
  assert.equal(rows.length, 0);
});
