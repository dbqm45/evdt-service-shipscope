-- Runs once, when the Postgres volume of compose.yaml is created. The app gets its own non-superuser role that owns
-- the database, as on Render and in `npm run dev`: a superuser would bypass Row-Level Security (CLAUDE.md, "Tenant
-- isolation"). The password comes from SHIPSCOPE_DB_PASSWORD (psql 15+ \getenv), never from this file.
\getenv app_password SHIPSCOPE_DB_PASSWORD
\if :{?app_password}
\else
  \echo 'SHIPSCOPE_DB_PASSWORD is not set'
  \quit 1
\endif
CREATE ROLE shipscope_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'app_password';
CREATE DATABASE shipscope OWNER shipscope_app;
