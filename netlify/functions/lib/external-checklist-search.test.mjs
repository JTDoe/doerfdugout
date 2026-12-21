import test from "node:test";
import assert from "node:assert/strict";
import { extractChecklistRows, selectChecklistPaths } from "./external-checklist-search.mjs";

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
  assert.equal(rows[0].insertName, "");
  assert.match(rows[0].source, /all-aces\.yaml#?$/);
});

test("does not invent player or card number for an empty checklist block", () => {
  const rows = extractChecklistRows(
    "- number: \n  uuid: empty\n",
    "data/baseball/2026-topps-update/checklists/sample.yaml"
  );
  assert.equal(rows.length, 0);
});

test("prioritizes checklist paths matching the visible set and insert clues", () => {
  const paths = [
    "data/baseball/2026-topps-series-1/checklists/base.yaml",
    "data/baseball/2026-topps-chrome/checklists/base.yaml",
    "data/baseball/2026-topps-chrome/checklists/ultra-violet.yaml",
    "data/baseball/2026-topps-update/checklists/base.yaml",
  ];
  const selected = selectChecklistPaths(paths, { set: "Topps Chrome", insert: "Ultra Violet" }, 2);
  assert.ok(selected.includes("data/baseball/2026-topps-chrome/checklists/ultra-violet.yaml"));
  assert.ok(selected.includes("data/baseball/2026-topps-chrome/checklists/base.yaml"));
});

test("spreads an unqualified checklist sample across product families", () => {
  const paths = [
    "data/baseball/2026-topps-series-1/checklists/base.yaml",
    "data/baseball/2026-topps-series-1/checklists/inserts.yaml",
    "data/baseball/2026-topps-chrome/checklists/base.yaml",
    "data/baseball/2026-topps-update/checklists/base.yaml",
    "data/baseball/2026-bowman/checklists/base.yaml",
  ];
  const selected = selectChecklistPaths(paths, {}, 4);
  assert.equal(new Set(selected.map(path => path.split("/")[2])).size, 4);
});

test("keeps player and team role mapping when entities are in a different order", () => {
  const yaml = `- number: 42
  subjects:
  - entities:
      - role: team
        name: Seattle Mariners
      - role: coach
        name: Scott Servais
      - role: player
        name: Julio Rodriguez
`;
  const rows = extractChecklistRows(yaml, "data/baseball/2026-topps-series-1/checklists/base.yaml");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].player, "Julio Rodriguez");
  assert.equal(rows[0].team, "Seattle Mariners");
});

test("does not promote a team or other subject to player when no player role exists", () => {
  const yaml = `- number: T-1
  subjects:
  - entities:
      - role: team
        name: Seattle Mariners
      - role: coach
        name: Scott Servais
`;
  const rows = extractChecklistRows(yaml, "data/baseball/2026-topps-series-1/checklists/team-cards.yaml");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].player, "");
  assert.equal(rows[0].team, "Seattle Mariners");
});

test("generic base checklist filename is not represented as a card insert", () => {
  const rows = extractChecklistRows(
    `- number: 100
  subjects:
  - entities:
      - role: player
        name: Bobby Witt Jr.
`,
    "data/baseball/2026-topps-chrome/checklists/base.yaml"
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].insertName, "");
  assert.equal(rows[0].checklistName, "base");
});

test("named checklist file may provide a possible insert label", () => {
  const rows = extractChecklistRows(
    `- number: AA-11
  subjects:
  - entities:
      - role: player
        name: Yoshinobu Yamamoto
`,
    "data/baseball/2026-topps-chrome/checklists/all-aces.yaml"
  );
  assert.equal(rows[0].insertName, "");
  assert.equal(rows[0].checklistName, "all aces");
});

test("specific checklist filename remains source metadata, not insert proof", () => {
  const rows = extractChecklistRows(
    `- number: AA-11
  subjects:
  - entities:
      - role: player
        name: Yoshinobu Yamamoto
`,
    "data/baseball/2026-topps-chrome/checklists/all-aces.yaml"
  );
  assert.equal(rows[0].insertName, "");
  assert.equal(rows[0].checklistName, "all aces");
});

test("known card number widens the checklist sample beyond the default limit", () => {
  const paths = Array.from({ length: 100 }, (_, i) =>
    "data/baseball/2026-topps-product-" + String(i).padStart(3, "0") + "/checklists/base.yaml"
  );
  assert.equal(selectChecklistPaths(paths, { cardNumber: "100" }, 80).length, 80);
  assert.equal(selectChecklistPaths(paths, {}, 24).length, 24);
});
