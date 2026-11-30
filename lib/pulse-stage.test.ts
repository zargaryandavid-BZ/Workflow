import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pulseStageFor, pulseStagesByTitle } from "./pulse-stage.ts";

describe("pulseStageFor", () => {
  it("running machine", () => {
    assert.deepEqual(
      pulseStageFor({ status: "in-production", steps: [
        { machine: "HP Indigo 6K", status: "completed" },
        { machine: "GM Laser", status: "active" },
      ] }),
      { label: "GM Laser · running", tone: "running" }
    );
  });
  it("next machine / any machine", () => {
    assert.equal(pulseStageFor({ status: "pending-review", steps: [{ machine: "HP Indigo 6K", status: "completed" }, { machine: "Karlville", status: "pending" }] })?.label, "Next: Karlville");
    assert.equal(pulseStageFor({ status: "pending-review", steps: [{ machine: "HP Indigo 6K", status: "completed" }, { machine: "Any machine", status: "pending" }] })?.label, "Pick next machine");
  });
  it("prepress / hold / ready", () => {
    assert.equal(pulseStageFor({ status: "prepress-active" })?.label, "Prepress · working");
    assert.equal(pulseStageFor({ status: "on-hold" })?.tone, "hold");
    assert.equal(pulseStageFor({ status: "ready-to-ship" })?.label, "Ready to ship");
  });
  it("maps by card title", () => {
    const m = pulseStagesByTitle([{ orderId: "15828-1", status: "prepress" }, { orderId: "", status: "prepress" }]);
    assert.deepEqual(Object.keys(m), ["15828-1"]);
  });
});
