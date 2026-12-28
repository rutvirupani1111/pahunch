-- Browser push: one row per browser that asked for notifications. It belongs to the signed-in session
-- that made it, so signing out, "sign out on other devices", a password change or an expired session
-- stops that browser's pushes at once (the row is deleted with the session).
create table if not exists push_subs (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  session_hash text not null references sessions(id_hash) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on push_subs (user_id);
create index if not exists push_subs_session on push_subs (session_hash);

GRANT SELECT, INSERT, UPDATE, DELETE ON push_subs TO pahunch_app;
