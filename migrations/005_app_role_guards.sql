-- Guards on the app role, so a bug or an injected query in the Worker still cannot do the worst things.
-- The Worker connects as pahunch_app, the only role these triggers limit. The owner role is not limited.
-- Additive only: two functions and their triggers. Safe to run again.
--   1. pahunch_app can never make anyone a reviewer, or change who a user is (id, space, email, demo role).
--   2. pahunch_app can never delete the main space (that would delete every real record with it), and
--      can never move a row from one space to another, so demo data and real data stay apart.

create or replace function pahunch_guard_users() returns trigger language plpgsql as $$
begin
  if current_user = 'pahunch_app' then
    if tg_op = 'INSERT' then
      if new.is_admin then
        raise exception 'pahunch_app cannot create reviewers' using errcode = '42501';
      end if;
    elsif new.is_admin is distinct from old.is_admin or new.id is distinct from old.id or new.space is distinct from old.space
      or new.email is distinct from old.email or new.demo_role is distinct from old.demo_role then
      raise exception 'pahunch_app cannot change who a user is' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create or replace trigger users_guard before insert or update on users for each row execute function pahunch_guard_users();

create or replace function pahunch_guard_space() returns trigger language plpgsql as $$
begin
  if current_user = 'pahunch_app' then
    if tg_table_name = 'spaces' then
      if old.kind = 'main' then
        raise exception 'pahunch_app cannot delete the main space' using errcode = '42501';
      end if;
      return old;
    end if;
    if new.space is distinct from old.space then
      raise exception 'pahunch_app cannot move a row to another space' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;

create or replace trigger spaces_keep_main before delete on spaces for each row execute function pahunch_guard_space();

create or replace trigger orgs_keep_space before update of space on orgs for each row execute function pahunch_guard_space();
create or replace trigger needs_keep_space before update of space on needs for each row execute function pahunch_guard_space();
create or replace trigger pledges_keep_space before update of space on pledges for each row execute function pahunch_guard_space();
create or replace trigger food_posts_keep_space before update of space on food_posts for each row execute function pahunch_guard_space();
create or replace trigger food_pickups_keep_space before update of space on food_pickups for each row execute function pahunch_guard_space();
create or replace trigger photos_keep_space before update of space on photos for each row execute function pahunch_guard_space();
