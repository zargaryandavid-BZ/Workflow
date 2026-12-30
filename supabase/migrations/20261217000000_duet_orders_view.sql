-- Look-only view of the Workflow board for the Claude connector in the CRM (/api/duet/mcp).
-- STABLE: Postgres refuses any insert, update or delete inside it. Adds one function;
-- changes no table, row, policy or existing function. Undo: drop function
--   public.duet_orders(text, text);
create or replace function public.duet_orders(p_key text, p_search text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '15s'
as $fn$
declare
  v_search text := nullif(btrim(left(p_search, 80)), '');
begin
  -- The caller proves it holds the connector key; only a double hash is kept here.
  if encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') <> 'e07aed593a7aadd30d4dfa925a16a7421bd78c5eebc80ad282ff8731d98cf063' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(to_jsonb(x) order by x.due nulls last, x.card), '[]'::jsonb)
    from (
      select o.title as card,
             coalesce(cu.name, '') as customer,
             coalesce(nullif(btrim(cu.company), ''), o.specs->>'company_name', '') as company,
             btrim(regexp_replace(c.name, '[^A-Za-z/():, ]', '', 'g')) as stage,
             floor(extract(epoch from now() - coalesce(o.last_moved_at, o.created_at)) / 86400)::int as days_in_stage,
             (coalesce(o.last_moved_at, o.created_at) at time zone 'America/Los_Angeles')::timestamp(0) as last_moved,
             o.due_date::date as due,
             coalesce(o.specs->>'request_owner_name', '') as owner,
             coalesce(o.specs->>'designer_name', '') as designer,
             (t.name ilike '%rush%' or o.specs->>'rush' = 'true') is true as rush,
             (o.specs->>'is_reorder' = 'true') is true as reorder,
             coalesce(o.specs->>'webhook_item_title', o.specs->>'webhook_order_title', '') as item,
             coalesce(o.specs->>'webhook_order_number', '') as order_number,
             coalesce(cu.phone, '') <> '' as has_phone,
             coalesce(cu.email, '') <> '' as has_email,
             (select max(m.created_at at time zone 'America/Los_Angeles')::timestamp(0) from public.order_sms_messages m where m.order_id = o.id and m.direction::text like 'out%') as we_texted,
             (select max(m.created_at at time zone 'America/Los_Angeles')::timestamp(0) from public.order_sms_messages m where m.order_id = o.id and m.direction::text like 'in%') as customer_texted,
             (select left(m.body, 300) from public.order_sms_messages m where m.order_id = o.id and m.direction::text like 'in%' order by m.created_at desc limit 1) as customer_last_text,
             case when o.internal_note is json array then (o.internal_note::jsonb)->-1 end as last_note
        from public.orders o
        join public.board_columns c on c.id = o.column_id
        left join public.customers cu on cu.id = o.customer_id
        left join public.tags t on t.id = o.tag_id
       where o.removed_at is null
         and case
           when v_search is null then c.name not like 'Finished%' and c.name not like 'Shipped Customer%'
           else position(lower(v_search) in lower(concat_ws(' ', o.title, cu.name, cu.company, o.specs->>'webhook_order_number', o.specs->>'crm_order_number'))) > 0
         end
       order by o.created_at desc
       limit case when v_search is null then 600 else 30 end
    ) x
  );
end;
$fn$;

revoke all on function public.duet_orders(text, text) from public, authenticated;
grant execute on function public.duet_orders(text, text) to anon;
