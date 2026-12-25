-- ============================================================
-- bxd.info 日历：日程自动笔记所需字段
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴 → Run
-- 可重复执行；不改变 notes 表现有的公开/私有权限规则
--
-- 用途：
--   1) summary       当天的天气 + 农历 + 节假日摘要
--   2) source        manual（手动）/ calendar（日程自动生成）
--   3) calendar_date 自动笔记对应的日期；手动笔记为 NULL
--                    唯一索引保证一天只有一条日程自动笔记
-- ============================================================

begin;

alter table public.notes
  add column if not exists summary text not null default '';

alter table public.notes
  add column if not exists source text not null default 'manual';

alter table public.notes
  add column if not exists calendar_date date;

-- 手动笔记 calendar_date 为 NULL，PostgreSQL 唯一索引允许多个 NULL；
-- 日程自动笔记写入具体日期后，同一日期只能有一条。
create unique index if not exists notes_calendar_date_uidx
  on public.notes (calendar_date);

commit;

-- 让 PostgREST 立即刷新字段缓存，避免刚加完字段仍提示找不到列
notify pgrst, 'reload schema';

-- ============================================================
-- 执行完自查（单独跑）：
--
--   select column_name, data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_name = 'notes'
--      and column_name in ('summary', 'source', 'calendar_date');
--   -- 应看到 3 行
--
--   select indexname, indexdef
--     from pg_indexes
--    where tablename = 'notes'
--      and indexname = 'notes_calendar_date_uidx';
--   -- 应看到唯一索引
-- ============================================================