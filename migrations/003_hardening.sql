-- Hardening: the same photo is kept once per item, food posts remember that their outcome was sent,
-- and indexes for the reviewer lookup, old-row cleanup, the food expiry sweep, and deletes that set
-- foreign keys to null (an account deleted, a demo space wiped). Additive only. The app role's table
-- grants already cover the new columns.

alter table photos add column if not exists sha text not null default '';
create unique index if not exists photos_same_file on photos (ref_type, ref_id, sha) where sha <> '';

alter table food_posts add column if not exists outcome_sent boolean not null default false;
create index if not exists food_outcome_due on food_posts (space, pickup_by) where status = 'open' and not outcome_sent;

create index if not exists users_reviewers on users (space) where is_admin or demo_role = 'reviewer';
create index if not exists rate_limits_window on rate_limits (window_start);
create index if not exists inbox_read_at on inbox (read_at) where read_at is not null;
create index if not exists invites_expires on invites (expires_at);
create index if not exists sessions_user_created on sessions (user_id, created_at desc);

create index if not exists orgs_created_by on orgs (created_by);
create index if not exists needs_created_by on needs (created_by);
create index if not exists invites_created_by on invites (created_by);
create index if not exists pickups_claimed_by on food_pickups (claimed_by);
create index if not exists pickups_space on food_pickups (space);
create index if not exists photos_uploaded_by on photos (uploaded_by);
create index if not exists photos_space on photos (space);
