\encoding UTF8
SET client_min_messages = warning;
\pset footer off
\pset expanded on
create extension if not exists pg_trgm;
-- small Persian table + trigram index, to see whether the index is used
drop table if exists trgm_probe_t;
create table trgm_probe_t (s text not null);
insert into trgm_probe_t select (array['سارا محمدی','علی کریمی','مهرنوش یزدانی','پریسا موسوی','کامران جعفری'])[1 + g % 5] || ' ' || g from generate_series(1, 5000) g;
create index trgm_probe_i on trgm_probe_t using gin (s gin_trgm_ops);
analyze trgm_probe_t;
create or replace function pg_temp.plan_uses_index(q text) returns boolean language plpgsql as $$
declare r text; begin
  set local enable_seqscan = off;
  for r in execute 'explain ' || q loop if r like '%Index Scan on trgm_probe_i%' then return true; end if; end loop;
  return false; end $$;
begin;
set local pg_trgm.word_similarity_threshold = 0.4;
select current_database() as db,
       (select datctype from pg_database where datname = current_database()) as ctype,
       coalesce(array_length(show_trgm('سارا'), 1), 0) as fa_trigrams,
       coalesce(array_length(show_trgm('علی محمدی'), 1), 0) as fa2_trigrams,
       coalesce(array_length(show_trgm('sara'), 1), 0) as en_trigrams,
       round(similarity('سارا', 'سرا')::numeric, 3) as fa_similarity,
       round(word_similarity('مهرنش', 'مهرنوش یزدانی')::numeric, 3) as fa_typo_word_similarity,
       ('مهرنش' <% 'مهرنوش یزدانی') as fa_typo_match_at_0_4,
       ('سارا محمدی' ilike '%ارا%') as ilike_ok,
       pg_temp.plan_uses_index($q$select * from trgm_probe_t where s ilike '%مهرنوش%'$q$) as ilike_uses_index,
       pg_temp.plan_uses_index($q$select * from trgm_probe_t where 'مهرنش' <% s$q$) as typo_uses_index,
       (select count(*) from trgm_probe_t where 'مهرنش' <% s) as typo_rows_found,
       case when coalesce(array_length(show_trgm('سارا'), 1), 0) > 0 then 'OK' else 'REFUSE' end as startup_check_would_say;
commit;
drop table trgm_probe_t;
