import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoStopEndedAt,
  timerDeadlineMs,
  zonedWallToUtcMs,
} from "./timer-auto-stop.ts";

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

test("shop wall time converts across PST and PDT", () => {
  assert.equal(iso(zonedWallToUtcMs(2026, 12, 15, 17.5)), "2026-12-16T01:30:00.000Z");
  assert.equal(iso(zonedWallToUtcMs(2026, 7, 15, 17.5)), "2026-07-16T00:30:00.000Z");
});

test("designer timer started during the day: deadline is 5:30pm that day", () => {
  // Tue 2026-12-15 1:10pm PST
  assert.equal(
    iso(timerDeadlineMs("2026-12-15T21:10:00Z", "designer")),
    "2026-12-16T01:30:00.000Z"
  );
});

test("prepress closes at 4pm", () => {
  assert.equal(
    iso(timerDeadlineMs("2026-12-09T22:41:48Z", "prepress")), // Wed 2:41pm
    "2026-12-10T00:00:00.000Z"
  );
});

test("after closing or on a closed day: 3 hour allowance", () => {
  // Tue 7pm PST
  assert.equal(
    iso(timerDeadlineMs("2026-12-16T03:00:00Z", "designer")),
    "2026-12-16T06:00:00.000Z"
  );
  // Sun 2026-12-20 10am PST — designer closed Sunday
  assert.equal(
    iso(timerDeadlineMs("2026-12-20T18:00:00Z", "designer")),
    "2026-12-20T21:00:00.000Z"
  );
  // Sat is open for designers, closed for Prepress
  assert.equal(
    iso(timerDeadlineMs("2026-12-19T18:00:00Z", "designer")),
    "2026-12-20T01:30:00.000Z"
  );
  assert.equal(
    iso(timerDeadlineMs("2026-12-19T18:00:00Z", "prepress")),
    "2026-12-19T21:00:00.000Z"
  );
});

test("waits for the 30 min grace, then ends at the deadline", () => {
  const timer = { started_at: "2026-12-15T21:10:00Z", paused_at: null, activity_type: "Design" };
  assert.equal(autoStopEndedAt(timer, Date.parse("2026-12-16T01:50:00Z")), null);
  assert.equal(
    autoStopEndedAt(timer, Date.parse("2026-12-16T02:00:00Z")),
    "2026-12-16T01:30:00.000Z"
  );
});

test("paused timer ends at the pause moment when earlier", () => {
  const timer = {
    started_at: "2026-12-04T21:35:31Z",
    paused_at: "2026-12-04T22:13:06Z",
    activity_type: "Design",
  };
  assert.equal(
    autoStopEndedAt(timer, Date.parse("2026-12-15T20:00:00Z")),
    "2026-12-04T22:13:06.000Z"
  );
});

test("prepress activity uses the prepress calendar", () => {
  const timer = { started_at: "2026-12-09T22:41:48Z", paused_at: null, activity_type: "Prepress" };
  assert.equal(
    autoStopEndedAt(timer, Date.parse("2026-12-15T20:00:00Z")),
    "2026-12-10T00:00:00.000Z"
  );
});
