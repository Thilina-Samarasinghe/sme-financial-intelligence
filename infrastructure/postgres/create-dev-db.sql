-- One-time setup for a native PostgreSQL install (e.g. PostgreSQL 18 on Windows).
-- Run as the postgres superuser:
--
--   "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -f infrastructure/postgres/create-dev-db.sql
--
-- CREATEDB lets `prisma migrate dev` create its temporary shadow database.
-- Development credentials only: never reuse them in production.

CREATE ROLE finsight WITH LOGIN PASSWORD 'finsight' CREATEDB;
CREATE DATABASE finsight OWNER finsight ENCODING 'UTF8' TEMPLATE template0;
