-- Migration: a VGen field on artist profiles
-- VGen (vgen.co) is where commissioned pieces are ordered, so an artist's VGen
-- page is a credit link of its own, next to their website and socials. Like the
-- other social fields it holds a handle ("Nadetauu") or a full profile link;
-- src/lib/artist-links.js turns either into the public link.
--
-- Additive only: code without this change ignores the column. Apply BEFORE the
-- code that reads it is deployed, with
-- `wrangler d1 execute cutetopop-db --file migrations/0007_add_artist_vgen.sql`
-- (--local, then --remote). Not `d1 migrations apply` (see AGENTS.md). Runs once:
-- a second run fails at ADD COLUMN because the column already exists.

ALTER TABLE artists ADD COLUMN vgen_handle TEXT;
