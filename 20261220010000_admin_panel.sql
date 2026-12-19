-- Massadelkin: secure admin foundation
-- Run in Supabase SQL Editor as project owner.

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  target_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  delta integer,
  reason text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated;

-- No direct client access to audit entries. Edge Function uses service_role.

create or replace function public.admin_adjust_masscoin(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_delta integer,
  p_reason text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance integer;
  v_new_balance integer;
begin
  if p_delta is null or p_delta = 0 or abs(p_delta) > 100000 then
    raise exception 'Invalid coin delta';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 or length(p_reason) > 300 then
    raise exception 'Reason must be 3-300 characters';
  end if;
  if not exists (
    select 1 from public.admin_users a
    where a.user_id = p_actor_user_id and a.role in ('owner', 'admin')
  ) then
    raise exception 'Not authorized';
  end if;

  -- Lock the target row to prevent concurrent balance updates from being lost.
  select greatest(0, coalesce((ud.data #>> '{gamification,coins}')::integer, 0))
    into v_balance
  from public.user_data ud
  where ud.user_id = p_target_user_id
  for update;

  if not found then
    raise exception 'Target user data not found';
  end if;

  v_new_balance := greatest(0, least(2000000000, v_balance + p_delta));

  update public.user_data ud
  set data = jsonb_set(
      coalesce(ud.data, '{}'::jsonb),
      '{gamification}',
      coalesce(ud.data -> 'gamification', '{}'::jsonb)
        || jsonb_build_object('coins', v_new_balance),
      true
    ),
    updated_at = now()
  where ud.user_id = p_target_user_id;

  insert into public.admin_audit_log
    (actor_user_id, target_user_id, action, delta, reason, details)
  values
    (p_actor_user_id, p_target_user_id, 'masscoin_adjustment', p_delta,
     trim(p_reason), jsonb_build_object('balance_before', v_balance, 'balance_after', v_new_balance));

  return v_new_balance;
end;
$$;

revoke all on function public.admin_adjust_masscoin(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.admin_adjust_masscoin(uuid, uuid, integer, text) to service_role;
