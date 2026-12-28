-- The Worker connects as pahunch_app, a login role made with plain SQL (not the Neon console), so it is
-- not a member of neon_superuser: no CREATE, no BYPASSRLS, no other schemas. The role is created once
-- with a generated password that lives only in the secrets file and the Worker's DATABASE_URL secret.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pahunch_app;

GRANT SELECT, INSERT, DELETE ON spaces TO pahunch_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, orgs, members, invites TO pahunch_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON needs, pledges, food_posts, food_pickups, photos TO pahunch_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON inbox, rate_limits TO pahunch_app;
GRANT USAGE ON SEQUENCE inbox_id_seq TO pahunch_app;
