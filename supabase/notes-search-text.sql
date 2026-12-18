-- ============================================================
-- bxd.info 笔记站：为「列表瘦身 + 服务端搜索」准备 search_text
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴 → Run
-- 可重复执行，不会重复建对象
-- ============================================================

begin;

-- 1) HTML 转纯文本
--    只把「<字母 / !」开头的当标签，避免正文里的 "a < b" 被误吞
--    实体统一换成空格，最后压缩空白
create or replace function public.notes_strip_html(input text)
returns text
language sql
immutable
as $$
  select btrim(
           regexp_replace(
             regexp_replace(
               regexp_replace(coalesce(input, ''), '<[a-zA-Z/!][^>]*>', ' ', 'g'),
               '&[a-zA-Z#0-9]+;', ' ', 'g'),
             '\s+', ' ', 'g')
         );
$$;

-- 2) 搜索文本 = 标题 + 正文纯文本 + 标签，全部小写
create or replace function public.notes_make_search_text(t text, c text, tag_list text[])
returns text
language sql
immutable
as $$
  select lower(
           coalesce(t, '') || ' ' ||
           public.notes_strip_html(c) || ' ' ||
           coalesce(array_to_string(tag_list, ' '), '')
         );
$$;

-- 3) 加列
alter table public.notes add column if not exists search_text text;

-- 4) 回填
--    回填会触发 notes_touch_updated_at，把所有笔记的「改于」刷成今天，
--    所以先临时关掉它，回填完再打开（包在事务里，失败会一起回滚）
do $$
begin
  if exists (
    select 1 from pg_trigger
     where tgname = 'notes_touch_updated_at'
       and tgrelid = 'public.notes'::regclass
  ) then
    execute 'alter table public.notes disable trigger notes_touch_updated_at';
  end if;
end $$;

update public.notes
   set search_text = public.notes_make_search_text(title, content, tags);

do $$
begin
  if exists (
    select 1 from pg_trigger
     where tgname = 'notes_touch_updated_at'
       and tgrelid = 'public.notes'::regclass
  ) then
    execute 'alter table public.notes enable trigger notes_touch_updated_at';
  end if;
end $$;

-- 5) 以后新增、修改时自动维护
create or replace function public.notes_sync_search_text()
returns trigger
language plpgsql
as $$
begin
  new.search_text := public.notes_make_search_text(new.title, new.content, new.tags);
  return new;
end;
$$;

drop trigger if exists notes_sync_search_text on public.notes;
create trigger notes_sync_search_text
  before insert or update of title, content, tags
  on public.notes
  for each row
  execute function public.notes_sync_search_text();

-- 6) trigram 索引：让 ilike '%关键词%' 走索引
--    中文里 3 字以上的词能吃到索引；1–2 字会退化成顺序扫描，数据量小，无所谓
create extension if not exists pg_trgm;
create index if not exists notes_search_text_trgm
  on public.notes using gin (search_text gin_trgm_ops);

commit;

-- ============================================================
-- 执行完自查（单独跑这两句）：
--
--   select count(*) filter (where search_text is null) as "没填上的",
--          count(*) as "总数"
--     from public.notes;
--
--   select title, left(search_text, 80) as "搜索文本预览"
--     from public.notes
--    order by created_at desc
--    limit 5;
--
--   应为 0 / 13，并且预览里没有 <p> 这类标签残留。
-- ============================================================
