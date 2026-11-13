\encoding UTF8
SET client_min_messages = warning;
\pset footer off
\echo '== server'
select version();
select datname, datlocprovider as provider, datcollate, datctype, pg_encoding_to_char(encoding) as enc
  from pg_database where datname in ('poshtiban_dev','poshtiban_test','template1') order by datname;
\echo '== creating throw-away databases (an error for an unknown locale name is expected and fine)'
drop database if exists trgm_check_default;
drop database if exists trgm_check_c;
drop database if exists trgm_check_fa;
drop database if exists trgm_check_en;
create database trgm_check_default;
create database trgm_check_c template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C';
create database trgm_check_fa template template0 encoding 'UTF8' locale 'fa-IR';
create database trgm_check_en template template0 encoding 'UTF8' locale 'en-US';
