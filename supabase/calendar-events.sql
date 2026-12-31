-- ============================================================
-- bxd.info 日历：私密单次日程表 calendar_events
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴 → Run
-- 可重复执行，不会重复建对象
--
-- 安全说明：
--   1) 所有日程均为私密事件，没有公开读取策略；
--   2) 仅 authenticated 且 auth.uid() = user_id 可读写；
--   3) anon / public 不授予任何表权限；service_role 仅授予表级读写权限，
--      供本机服务用 Secret key 直写云端（仍绕过 RLS，密钥只存 local/.env）；
--   4) 建议在 Authentication → Settings 关闭公开注册（Allow new users to sign up），
--      只保留你自己的管理员账号。
-- ============================================================

begin;

create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  event_date date not null,
  start_time time,
  end_time time,
  all_day boolean not null default false,
  type text not null default 'life' check (type in ('work', 'life')),
  detail text not null default '',
  remind_minutes integer not null default 15 check (remind_minutes in (-1, 0, 5, 15, 30, 60, 1440)),
  reminded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_events_time_order check (
    all_day
    or start_time is null
    or end_time is null
    or end_time >= start_time
  ),
  constraint calendar_events_all_day_no_time check (
    not all_day
    or (start_time is null and end_time is null)
  )
);

-- 分类简化为“工作 / 生活”两类：旧数据“家庭 / 练琴”归入“生活”
update public.calendar_events set type = 'life' where type in ('family', 'music');
alter table public.calendar_events drop constraint if exists calendar_events_type_check;
alter table public.calendar_events
  add constraint calendar_events_type_check check (type in ('work', 'life'));

-- 按月 / 按日读取都走 (user_id, event_date)
create index if not exists calendar_events_user_date_idx
  on public.calendar_events (user_id, event_date);

-- 自动维护 updated_at
create or replace function public.calendar_events_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists calendar_events_touch_updated_at on public.calendar_events;
create trigger calendar_events_touch_updated_at
  before update on public.calendar_events
  for each row
  execute function public.calendar_events_touch_updated_at();

-- 行级安全：仅本人可读写
alter table public.calendar_events enable row level security;

drop policy if exists "calendar_events_select_own" on public.calendar_events;
create policy "calendar_events_select_own"
  on public.calendar_events
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "calendar_events_insert_own" on public.calendar_events;
create policy "calendar_events_insert_own"
  on public.calendar_events
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "calendar_events_update_own" on public.calendar_events;
create policy "calendar_events_update_own"
  on public.calendar_events
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "calendar_events_delete_own" on public.calendar_events;
create policy "calendar_events_delete_own"
  on public.calendar_events
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- 明确收回匿名与公共权限，只给登录用户
revoke all on table public.calendar_events from public;
revoke all on table public.calendar_events from anon;
grant select, insert, update, delete on table public.calendar_events to authenticated;

-- 本机 bxd.info 本地服务用 service_role（sb_secret_... / service_role JWT）直写云端
-- service_role 绕过 RLS，但 PostgreSQL 仍要求表级授权
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.calendar_events to service_role;

commit;

-- ============================================================
-- 执行完自查（单独跑）：
--
--   select relname, relrowsecurity
--     from pg_class
--    where oid = 'public.calendar_events'::regclass;
--   -- 应为 calendar_events | true
--
--   select policyname, cmd, roles
--     from pg_policies
--    where tablename = 'calendar_events';
--   -- 应有 4 条策略，roles 均为 {authenticated}
--
--   select grantee, privilege_type
--     from information_schema.role_table_grants
--    where table_name = 'calendar_events'
--      and grantee in ('anon', 'authenticated', 'PUBLIC');
--   -- anon / PUBLIC 应无任何权限
-- ============================================================