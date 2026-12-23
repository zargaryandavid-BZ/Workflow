-- Fast button "Reprint" option (David 2026-12-23): when ticked, pressing the
-- button asks "What was the problem?", tags the card Reprint (specs.reprint)
-- and saves the problem in Production notes, then moves the card to the
-- button's destination (e.g. Prepress) like any Fast button.
alter table public.fast_action_buttons
  add column if not exists reprint boolean not null default false;
