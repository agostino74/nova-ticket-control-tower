import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openDatabase } from "./database";
import { seedDatabase } from "./seed";
import { getTicket, listTickets } from "../tickets/repository";

const db = openDatabase(":memory:");
seedDatabase(db);
after(() => db.close());

function ticketByNumber(number: string) {
  const row = db.prepare("SELECT id FROM tickets WHERE number = ?").get(number) as { id: number };
  const ticket = getTicket(db, row.id);
  assert.ok(ticket);
  return ticket;
}

test("demo data covers the dashboard monitoring scenarios and preserves other assignees", () => {
  const breached = ticketByNumber("INC1004520");
  const atRisk = ticketByNumber("INC1004864");
  const overdue = ticketByNumber("INC1004798");
  const missingAction = ticketByNumber("INC1004880");
  const incompletePlan = ticketByNumber("INC1004760");
  db.prepare("UPDATE tickets SET status_since = ? WHERE number = 'INC1004836'")
    .run(new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString());
  const waitingL2 = ticketByNumber("INC1004836");
  const retestToday = ticketByNumber("INC1004612");
  const verificationKo = ticketByNumber("INC1004588");
  db.prepare("UPDATE tickets SET next_check_at = ? WHERE number = 'INC1004822'")
    .run(new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString());
  const regular = ticketByNumber("INC1004822");

  assert.equal(breached.monitoring_flags.sla_breached, true);
  assert.equal(atRisk.monitoring_flags.sla_at_risk, true);
  assert.equal(overdue.monitoring_flags.action_overdue, true);
  assert.equal(overdue.monitoring_flags.waiting_l3, true);
  assert.equal(missingAction.monitoring_flags.action_missing, true);
  assert.equal(incompletePlan.monitoring_flags.planning_incomplete, true);
  assert.equal(incompletePlan.monitoring_flags.waiting_l3, true);
  assert.equal(waitingL2.monitoring_flags.waiting_l2_verification, true);
  assert.equal(retestToday.monitoring_flags.retest_due_today, true);
  assert.equal(verificationKo.monitoring_flags.verification_failed, true);
  assert.equal(regular.operational_attention_score, 0);
  assert.equal(regular.l2_assignee, "G. Ferri");

  const assignedToDemo = listTickets(db, {}).filter((ticket) => ticket.l2_assignee === "Agostino Di Meglio");
  assert.ok(assignedToDemo.length >= 4);
  assert.ok(listTickets(db, {}).some((ticket) => ticket.l2_assignee !== "Agostino Di Meglio"));
});

test("existing demo databases receive a one-time, append-only mock refresh", () => {
  const row = db.prepare("SELECT id FROM tickets WHERE number = 'INC1004836'").get() as { id: number };
  const eventsBefore = (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?").get(row.id) as { count: number }).count;
  db.prepare("UPDATE tickets SET l2_assignee = 'M. Sala' WHERE id = ?").run(row.id);
  db.prepare("DELETE FROM demo_seed_versions WHERE version = 1").run();

  seedDatabase(db);
  assert.equal(ticketByNumber("INC1004836").l2_assignee, "Agostino Di Meglio");
  const eventsAfterRefresh = (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?").get(row.id) as { count: number }).count;
  assert.ok(eventsAfterRefresh > eventsBefore);

  seedDatabase(db);
  const eventsAfterSecondSeed = (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?").get(row.id) as { count: number }).count;
  assert.equal(eventsAfterSecondSeed, eventsAfterRefresh);
});
