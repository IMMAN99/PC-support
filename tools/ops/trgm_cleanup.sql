SET client_min_messages = warning;
\echo '== cleaning up'
drop database if exists trgm_check_default;
drop database if exists trgm_check_c;
drop database if exists trgm_check_fa;
drop database if exists trgm_check_en;
\echo '== done'
