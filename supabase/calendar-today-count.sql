-- ============================================================
-- bxd.info 首页页脚：公开“今天有多少条日程”计数
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴 → Run
-- 可重复执行，不会重复建对象
--
-- 安全说明：
--   1) 只返回当天日程的条数（整数），不返回标题、时间、备注等任何日程内容；
--   2) 使用 security definer 绕过 calendar_events 的行级安全，仅用于 count(*)；
--   3) 只给 anon / authenticated 执行权限，首页未登录也能显示条数。
-- ============================================================

begin;

create or replace function public.calendar_today_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.calendar_events
  where event_date = (now() at time zone 'Asia/Shanghai')::date;
$$;

revoke all on function public.calendar_today_count() from public;
revoke all on function public.calendar_today_count() from anon;
revoke all on function public.calendar_today_count() from authenticated;
grant execute on function public.calendar_today_count() to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- ============================================================
-- 执行后自查（单独跑）：
--   select public.calendar_today_count();
-- ============================================================