import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildHeldApprovalMetadata,
  isHeldApprovalLate,
  parseHeldApprovalSend,
} from "./held-approval-send.ts";

describe("held approval send", () => {
  const meta = buildHeldApprovalMetadata({
    channel: "both",
    notificationId: "lead",
    siblingNotificationIds: ["part2"],
    toEmail: " typed@example.com ",
    toPhone: "+15555550100",
    ccEmails: ["cc@example.com"],
    subject: "Proof 1",
    messageBody: "Hello",
  });

  it("keeps the typed contact for the held card", () => {
    const send = parseHeldApprovalSend(JSON.parse(JSON.stringify(meta)), "lead");
    assert.equal(send?.toEmail, "typed@example.com");
    assert.equal(send?.toPhone, "+15555550100");
    assert.deepEqual(send?.ccEmails, ["cc@example.com"]);
    assert.equal(send?.extraSmsPhones, undefined);
    assert.equal(send?.subject, "Proof 1");
    assert.equal(send?.messageBody, "Hello");
  });

  it("sibling parts get the contact but not the lead card's wording", () => {
    assert.deepEqual(meta.notificationIds, ["lead", "part2"]);
    const send = parseHeldApprovalSend(meta, "part2");
    assert.equal(send?.toEmail, "typed@example.com");
    assert.equal(send?.subject, null);
    assert.equal(send?.messageBody, null);
  });

  it("old entries without details fall back to the saved customer", () => {
    assert.equal(parseHeldApprovalSend({ channel: "email" }, "lead"), null);
    assert.equal(parseHeldApprovalSend(null, "lead"), null);
  });

  it("is late only after the limit", () => {
    const now = Date.parse("2026-12-23T12:10:00Z");
    assert.equal(isHeldApprovalLate("2026-12-23T12:00:00Z", 600_000, now), true);
    assert.equal(isHeldApprovalLate("2026-12-23T12:01:00Z", 600_000, now), false);
    assert.equal(isHeldApprovalLate("bad", 600_000, now), false);
  });
});
