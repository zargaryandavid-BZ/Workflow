import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addWorkingDays,
  formatOrderDueDisplay,
  formatPendingDueChipLabel,
  holdAfterApprovalLateChip,
  isPendingAfterApprovalDue,
  materializeAfterApprovalDue,
  recomputeDueFromProcessingDays,
  resolveWebhookDue,
  anchorDueAtApproval,
  ensureDuePastApproval,
} from "./due-date.ts";

describe("addWorkingDays", () => {
  it("Friday + 5 working days → next Friday", () => {
    // 2026-07-24 is a Friday
    assert.equal(addWorkingDays("2026-07-24", 5), "2026-07-31");
  });

  it("Thursday + 1 working day → Friday", () => {
    // 2026-07-23 is a Thursday
    assert.equal(addWorkingDays("2026-07-23", 1), "2026-07-24");
  });

  it("Friday + 1 working day → Monday (weekend skipped)", () => {
    assert.equal(addWorkingDays("2026-07-24", 1), "2026-07-27");
  });

  it("skips Dec 31 and Jan 1, when the shop is closed", () => {
    assert.equal(addWorkingDays("2026-12-30", 1), "2027-01-04");
    assert.equal(addWorkingDays("2026-12-29", 1), "2026-12-30");
    assert.equal(addWorkingDays("2026-12-28", 5), "2027-01-06");
  });

  it("skips federal holidays", () => {
    assert.equal(addWorkingDays("2027-01-15", 1), "2027-01-19"); // MLK Day
    assert.equal(addWorkingDays("2027-05-28", 1), "2027-06-01"); // Memorial Day
    assert.equal(addWorkingDays("2027-11-24", 1), "2027-11-26"); // Thanksgiving
  });
});

describe("resolveWebhookDue", () => {
  it("fixed absolute due", () => {
    const r = resolveWebhookDue({
      due_date: "2026-08-20",
      due_date_mode: "fixed",
      due_date_status: "set",
    });
    assert.equal(r.dueDate, "2026-08-20");
    assert.equal(r.specs.due_date_status, "set");
    assert.equal(r.specs.due_date_mode, "fixed");
  });

  it("old payload with only due_date → fixed absolute", () => {
    const r = resolveWebhookDue({ due_date: "2026-08-20" });
    assert.equal(r.dueDate, "2026-08-20");
    assert.equal(r.specs.due_date_status, "set");
    assert.equal(r.specs.due_date_mode, "fixed");
  });

  it("after approval before confirm — no invented calendar date", () => {
    const r = resolveWebhookDue({
      due_date: "",
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_label: "5 working days after approval",
      due_date_status: "pending_approval",
    });
    assert.equal(r.dueDate, null);
    assert.equal(r.specs.due_date_mode, "after_approval");
    assert.equal(r.specs.due_processing_days, 5);
    assert.equal(r.specs.due_date_status, "pending_approval");
    assert.equal(r.specs.due_date_label, "5 working days after approval");
  });

  it("materialized after-approval overwrites relative state", () => {
    const r = resolveWebhookDue({
      due_date: "2026-07-31",
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_anchor_at: "2026-07-24T19:12:00.000Z",
      due_date_status: "set",
      due_date_label: "Jul 31, 2026 (5 working days after approval)",
    });
    assert.equal(r.dueDate, "2026-07-31");
    assert.equal(r.specs.due_date_status, "set");
    assert.equal(r.specs.due_processing_days, 5);
    assert.equal(r.specs.due_anchor_at, "2026-07-24T19:12:00.000Z");
  });

  it("empty due_date without relative fields → no due", () => {
    const r = resolveWebhookDue({ due_date: "" });
    assert.equal(r.dueDate, null);
    assert.equal(r.specs.due_date_status, "none");
  });
});

describe("display helpers", () => {
  it("shows pending label when no absolute date", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "pending_approval",
      due_date_label: "5 working days after approval",
    };
    assert.equal(isPendingAfterApprovalDue(null, specs), true);
    assert.equal(
      formatOrderDueDisplay(null, specs, (d) => d),
      "5 working days after approval"
    );
    assert.equal(formatPendingDueChipLabel(specs), "5 wd after approval");
  });

  it("treats a preview calendar date as still pending before approval", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "pending_approval",
      due_date_label: "5 working days after approval",
    };
    assert.equal(isPendingAfterApprovalDue("2026-08-31", specs), true);
    assert.equal(formatPendingDueChipLabel(specs), "5 wd after approval");
  });

  it("prefers absolute date once approval has set the clock", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "set",
      due_anchor_at: "2026-07-24T19:12:00.000Z",
      due_date_label: "5 working days after approval",
    };
    assert.equal(isPendingAfterApprovalDue("2026-07-31", specs), false);
    assert.equal(
      formatOrderDueDisplay("2026-07-31", specs, (d) => `ABS:${d}`),
      "ABS:2026-07-31"
    );
  });

  it("holds Late while Waiting Approval even if a leftover calendar due is set", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "set",
    };
    assert.equal(
      holdAfterApprovalLateChip("2026-08-31", specs, true),
      true
    );
    assert.equal(
      holdAfterApprovalLateChip("2026-08-31", specs, false),
      false
    );
  });

  it("does not hold Late for a fixed due in Waiting Approval", () => {
    assert.equal(
      holdAfterApprovalLateChip(
        "2026-08-31",
        { due_date_mode: "fixed", due_date_status: "set" },
        true
      ),
      false
    );
  });
});

describe("materializeAfterApprovalDue", () => {
  it("materializes pending after-approval on approval day", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "pending_approval",
    };
    // Friday approval → due next Friday (local calendar day)
    const r = materializeAfterApprovalDue(
      specs,
      null,
      new Date(2026, 6, 24, 12, 0, 0)
    );
    assert.ok(r);
    assert.equal(r!.dueDate, "2026-07-31");
    assert.equal(r!.specs.due_date_status, "set");
    assert.equal(r!.specs.due_processing_days, 5);
    assert.ok(r!.specs.due_anchor_at);
  });

  it("replaces a preview calendar date when approval finally happens", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "pending_approval",
    };
    const r = materializeAfterApprovalDue(
      specs,
      "2026-08-01",
      new Date(2026, 6, 24, 12, 0, 0)
    );
    assert.ok(r);
    assert.equal(r!.dueDate, "2026-07-31");
    assert.equal(r!.specs.due_date_status, "set");
    assert.ok(r!.specs.due_anchor_at);
  });

  it("does not overwrite an already anchored calendar due", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "set",
      due_anchor_at: "2026-07-24T15:00:00.000Z",
    };
    const r = materializeAfterApprovalDue(specs, "2026-07-31", new Date());
    assert.equal(r, null);
  });
});

describe("recomputeDueFromProcessingDays", () => {
  it("recomputes from the same anchor when N changes", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "set",
      due_anchor_at: "2026-07-24T15:00:00.000Z",
    };
    const r = recomputeDueFromProcessingDays(specs, "2026-07-31", 1);
    assert.ok(r);
    assert.equal(r!.dueDate, "2026-07-27"); // Friday + 1 wd → Monday
    assert.equal(r!.specs.due_processing_days, 1);
  });

  it("keeps pending (no calendar date) when still awaiting approval", () => {
    const specs = {
      due_date_mode: "after_approval",
      due_processing_days: 5,
      due_date_status: "pending_approval",
    };
    const r = recomputeDueFromProcessingDays(specs, null, 3);
    assert.ok(r);
    assert.equal(r!.dueDate, null);
    assert.equal(r!.specs.due_processing_days, 3);
    assert.equal(r!.specs.due_date_status, "pending_approval");
  });
});

describe("anchorDueAtApproval (Hayk 2026-11-24, order 15815)", () => {
  // CRM sent 15815 anchored at order time (Thu Nov 19 → due Thu Nov 26).
  const crmSpecs = {
    due_date_mode: "after_approval",
    due_processing_days: 5,
    due_anchor_at: "2026-11-19T23:47:20.859Z",
    due_date_status: "set",
  };
  it("restarts the clock at approval: Mon Nov 23 + 5 wd = Tue Dec 1 (Thanksgiving)", () => {
    const r = anchorDueAtApproval(crmSpecs, "2026-11-26", "2026-11-23T20:00:00Z");
    assert.ok(r);
    assert.equal(r.dueDate, "2026-12-01");
    assert.equal(r.specs.due_anchor_source, "approval");
  });
  it("uses the Los Angeles business day, not UTC", () => {
    // 2026-11-24 04:00 UTC = Mon Nov 23 8pm in LA.
    const r = anchorDueAtApproval(crmSpecs, "2026-11-26", "2026-11-24T04:00:00Z");
    assert.equal(r?.dueDate, "2026-12-01");
  });
  it("does nothing once approval-anchored, for staff dates, or fixed mode", () => {
    assert.equal(
      anchorDueAtApproval({ ...crmSpecs, due_anchor_source: "approval" }, "2026-11-26"),
      null
    );
    assert.equal(
      anchorDueAtApproval({ ...crmSpecs, due_staff_edited_at: "2026-11-20T00:00:00Z" }, "2026-11-26"),
      null
    );
    assert.equal(anchorDueAtApproval({ due_date_mode: "fixed" }, "2026-11-26"), null);
  });
  it("never shortens", () => {
    assert.equal(
      anchorDueAtApproval(crmSpecs, "2026-12-15", "2026-11-23T20:00:00Z"),
      null
    );
  });
  it("unapproved cards hold the chip; approved ones show the real date", () => {
    assert.equal(holdAfterApprovalLateChip("2026-11-23", crmSpecs, true), true);
    assert.equal(
      holdAfterApprovalLateChip(
        "2026-11-30",
        { ...crmSpecs, due_anchor_source: "approval" },
        true
      ),
      false
    );
  });
});

describe("ensureDuePastApproval (order 16083)", () => {
  const at = "2026-12-10T22:44:46Z"; // Thu in Los Angeles
  it("exact reorder that arrived with no date gets 5 working days", () => {
    for (const specs of [
      { due_date_status: "none" },
      { due_date_mode: "after_approval", due_processing_days: 5, due_date_status: "pending_approval" },
    ]) {
      const r = ensureDuePastApproval(specs, null, at);
      assert.equal(r?.dueDate, "2026-12-17");
      assert.equal(r?.specs.due_date_status, "set");
      assert.equal(r?.specs.due_anchor_source, "approval");
    }
  });
  it("keeps the source's own number of days", () => {
    assert.equal(
      ensureDuePastApproval({ due_date_mode: "after_approval", due_processing_days: 10 }, null, at)?.dueDate,
      "2026-12-24"
    );
  });
  it("never touches a fixed or staff-set date", () => {
    assert.equal(ensureDuePastApproval({ due_date_mode: "fixed" }, "2026-12-18", at), null);
    assert.equal(
      ensureDuePastApproval({ due_staff_edited_at: "2026-12-16T18:57:53Z" }, "2026-12-18", at),
      null
    );
  });
});
