import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyCustomerReply,
  openReplyAlert,
  replyOwnerId,
  replyStaffMessage,
  shopHoursBetween,
  staffTextAllowed,
} from "./customer-reply-alert.ts";

const reply = (at: string, messageBody: string, kind: string) => ({
  action: "customer_replied",
  created_at: at,
  metadata: { messageBody, phone: "+15550001111", alert: { kind } },
});

describe("classifyCustomerReply", () => {
  it("finds people asking for a call", () => {
    for (const t of [
      "Please call",
      "Hello, please call",
      "Someone please call",
      "call me",
      "Can you call me back?",
      "Hello , can someone reach out to me about this ?",
      "Give me a call when you can",
      "CALL",
    ])
      assert.equal(classifyCustomerReply(t), "call", t);
  });
  it("does not read other words as a call request", () => {
    for (const t of ["Don't call me, text only", "What do you call this material?", "I'm good with the 128", "Is it ready?", "no"])
      assert.equal(classifyCustomerReply(t), "message", t);
  });
  it("stays quiet for thanks and emoji, flags stop", () => {
    for (const t of ["Ok thanks!", "Thank you so much", "👍", "Got it, thanks", "  "])
      assert.equal(classifyCustomerReply(t), null, t);
    assert.equal(classifyCustomerReply("Stop"), "stop");
    assert.equal(classifyCustomerReply("ok but the color is wrong"), "message");
  });
});

describe("openReplyAlert", () => {
  const call = reply("2026-12-14T18:00:00Z", "Please call", "call");
  it("ignores replies from before the feature", () => {
    assert.equal(openReplyAlert([{ ...call, metadata: { messageBody: "hi" } }]), null);
  });
  it("closes on a staff text or the button, not on automatic texts", () => {
    const later = (action: string, metadata = {}) => ({ action, metadata, created_at: "2026-12-14T19:00:00Z" });
    assert.equal(openReplyAlert([call, later("texted", { source: "manual_sms" })]), null);
    assert.equal(openReplyAlert([call, later("customer_reply_handled")]), null);
    assert.equal(openReplyAlert([call, later("texted", { buttonId: "x" })])?.kind, "call");
    assert.equal(openReplyAlert([later("customer_reply_escalated"), call])?.escalated, true);
  });
  it("keeps the call request and its clock when they text again", () => {
    const a = openReplyAlert([reply("2026-12-14T19:00:00Z", "hello?", "message"), call]);
    assert.equal(a?.kind, "call");
    assert.equal(a?.at, call.created_at);
    assert.equal(a?.text, "Please call\nhello?");
  });
});

describe("shop hours", () => {
  const h = (a: string, b: string) => shopHoursBetween(Date.parse(a), Date.parse(b));
  it("counts Mon-Sat 9:30-5:30 Pacific only", () => {
    assert.equal(h("2026-12-14T18:00:00Z", "2026-12-14T20:00:00Z"), 2);
    // 5pm Monday to 10am Tuesday = 30 + 30 minutes.
    assert.equal(h("2026-12-15T01:00:00Z", "2026-12-15T18:00:00Z"), 1);
    // All of Sunday.
    assert.equal(h("2026-12-13T08:00:00Z", "2026-12-14T08:00:00Z"), 0);
  });
  it("texts staff only 8am-8pm", () => {
    assert.equal(staffTextAllowed(Date.parse("2026-12-14T10:00:00Z")), false);
    assert.equal(staffTextAllowed(Date.parse("2026-12-14T18:00:00Z")), true);
  });
});

describe("replyOwnerId", () => {
  const members = [
    { id: "e", full_name: "Ernesto", role: "account_manager" },
    { id: "m", full_name: "Maria Israyelyan", role: "account_manager" },
    { id: "h", full_name: "Hayk", role: "admin" },
    { id: "d", full_name: "Marianna", role: "designer" },
  ];
  const own = (created_by: string | null, name?: string) =>
    replyOwnerId({ created_by, specs: name ? { request_owner_name: name } : {} }, members);
  it("prefers the named salesperson, then the creator, then nobody", () => {
    assert.equal(own("h", "Ernesto"), "e");
    assert.equal(own(null, "Maria"), "m");
    assert.equal(own("h"), "h");
    assert.equal(own("d"), null);
    assert.equal(own(null, "Safe Care Owner"), null);
  });
});

it("never claims nobody called when JustCall could not be checked", () => {
  const base = { kind: "call" as const, job: "100-1", customer: "Acme", phone: null, text: "call me", url: "u" };
  assert.match(
    replyStaffMessage({ ...base, overdue: { owner: "Ernesto", callCheck: "unknown" } }).body,
    /could not check JustCall/
  );
  assert.match(
    replyStaffMessage({ ...base, overdue: { owner: null, callCheck: "none" } }).body,
    /no call with them since/
  );
});
