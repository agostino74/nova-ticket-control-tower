import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServiceNowJournal } from "./ServiceNowJournal";

test("separates ServiceNow notes and comments while preserving their text and timestamps", () => {
  const value = [
    "12/12/2026 12:49:20 - Operatore A (Note di lavoro)",
    "Prima riga",
    "Seconda riga",
    "",
    "12/12/2026 12:05:01 - Operatore B (Commenti)",
    "12/12/2026 11:00:00 è un orario citato nel commento.",
  ].join("\r\n");
  assert.deepEqual(parseServiceNowJournal(value), [
    { timestamp: "12/12/2026 12:49:20", author: "Operatore A", type: "Nota di lavoro", text: "Prima riga\nSeconda riga" },
    { timestamp: "12/12/2026 12:05:01", author: "Operatore B", type: "Commento", text: "12/12/2026 11:00:00 è un orario citato nel commento." },
  ]);
  assert.deepEqual(parseServiceNowJournal("Testo senza intestazione"), [{ text: "Testo senza intestazione" }]);
});
