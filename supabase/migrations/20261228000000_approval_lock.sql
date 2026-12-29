-- Lock what the customer decided on (Hayk 2026-12-28, BZ-913).
--
-- An approval only stored "approved" + a time, so /respond rebuilt the specs
-- from the live card: change Roll Direction after approval and the customer's
-- approval appeared to change too. Each decided round now keeps its own copy of
-- the specs, SKUs and proof pictures it was decided on.
--
-- Additive and nullable. Rounds decided before this stay null and keep showing
-- the live card. The app works without the column (nothing is locked).
alter table public.job_notifications
  add column if not exists approval_lock jsonb;

comment on column public.job_notifications.approval_lock is
  'Specs, SKUs and proof picture index exactly as decided by the customer (see lib/approval-lock.ts).';

notify pgrst, 'reload schema';
