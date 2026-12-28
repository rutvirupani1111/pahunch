-- Pahunch schema. Every row lives in a space: 'main' for real use, or one short-lived demo space per
-- visitor, so demo data can never mix with real data and is deleted in one cascade.

create table spaces (
  id text primary key,
  kind text not null check (kind in ('main', 'demo')),
  ip_key text,
  created_at timestamptz not null default now()
);
insert into spaces (id, kind) values ('main', 'main');

create table users (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  email text,
  name text not null,
  phone text not null default '',
  pw_hash text,
  recovery_hash text,
  lang text not null default 'en' check (lang in ('en', 'hi', 'gu')),
  is_admin boolean not null default false,
  demo_role text,
  donor_name text not null default '',
  city text not null default '',
  city_slug text not null default '',
  area text not null default '',
  pw_changed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index users_email_key on users (email) where email is not null;
create index users_space on users (space);

create table sessions (
  id_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  device text not null default ''
);
create index sessions_user on sessions (user_id);
create index sessions_expires on sessions (expires_at);

-- An organisation is an NGO (school, shelter, trust...) or a giving team (company, society, college).
create table orgs (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  kind text not null check (kind in ('ngo', 'team')),
  slug text not null unique,
  name text not null,
  org_type text not null,
  city text not null,
  city_slug text not null,
  area text not null default '',
  address text not null default '',
  phone text not null default '',
  about text not null default '',
  accepts_items boolean not null default true,
  accepts_cooked boolean not null default false,
  accepts_ration boolean not null default false,
  cap_plates int not null default 0 check (cap_plates between 0 and 5000),
  cap_kg int not null default 0 check (cap_kg between 0 and 2000),
  darpan_id text not null default '',
  reg_12a text not null default '',
  reg_80g text not null default '',
  lat double precision,
  lng double precision,
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected', 'suspended', 'active')),
  review_note text not null default '',
  reviewed_at timestamptz,
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index orgs_browse on orgs (space, kind, city_slug, status);
create index orgs_review on orgs (space, status, created_at) where kind = 'ngo';

create table members (
  org_id text not null references orgs(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  role text not null check (role in ('admin', 'staff', 'volunteer', 'member')),
  vehicle text not null default 'none' check (vehicle in ('none', 'bike', 'car', 'tempo')),
  area text not null default '',
  availability text not null default '',
  joined_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index members_user on members (user_id);

create table invites (
  id text primary key,
  org_id text not null references orgs(id) on delete cascade,
  role text not null check (role in ('admin', 'staff', 'volunteer', 'member')),
  token_hash text not null unique,
  created_by text references users(id) on delete set null,
  uses int not null default 0,
  max_uses int not null default 50,
  expires_at timestamptz not null,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);
create index invites_org on invites (org_id);

-- pledged counts items promised or already received; received counts items the NGO confirmed.
create table needs (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  org_id text not null references orgs(id) on delete cascade,
  title text not null,
  category text not null,
  quantity int not null check (quantity between 1 and 100000),
  unit text not null default '',
  spec text not null default '',
  for_whom text not null default '',
  needed_by date,
  dropoff text not null default '',
  timings text not null default '',
  shop_url text not null default '',
  pledged int not null default 0,
  received int not null default 0,
  status text not null default 'open' check (status in ('open', 'fulfilled', 'closed')),
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  check (pledged >= 0 and pledged <= quantity and received >= 0 and received <= pledged)
);
create index needs_browse on needs (space, status, created_at desc);
create index needs_org on needs (org_id, status, created_at desc);

create table pledges (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  need_id text not null references needs(id) on delete cascade,
  org_id text not null references orgs(id) on delete cascade,
  donor_id text references users(id) on delete set null,
  team_id text references orgs(id) on delete set null,
  qty int not null check (qty between 1 and 100000),
  method text not null check (method in ('dropoff', 'courier', 'shop')),
  note text not null default '',
  code text not null,
  status text not null default 'pledged' check (status in ('pledged', 'received', 'cancelled', 'not_received')),
  received_qty int not null default 0 check (received_qty >= 0 and received_qty <= qty),
  received_at timestamptz,
  created_at timestamptz not null default now()
);
create index pledges_need on pledges (need_id, created_at);
create index pledges_donor on pledges (donor_id, created_at desc);
create index pledges_team on pledges (team_id, created_at desc) where team_id is not null;
create index pledges_org on pledges (org_id, status, created_at desc);
create unique index pledges_code on pledges (space, code);

create table food_posts (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  donor_id text references users(id) on delete set null,
  donor_name text not null,
  dishes text not null,
  diet text not null check (diet in ('veg', 'nonveg', 'egg')),
  qty int not null check (qty between 1 and 5000),
  unit text not null check (unit in ('plates', 'kg')),
  remaining int not null,
  cooked_at timestamptz not null,
  pickup_by timestamptz not null,
  address text not null,
  area text not null,
  city text not null,
  city_slug text not null,
  contact_phone text not null,
  notes text not null default '',
  lat double precision,
  lng double precision,
  status text not null default 'open' check (status in ('open', 'cancelled')),
  created_at timestamptz not null default now(),
  check (remaining >= 0 and remaining <= qty)
);
create index food_city on food_posts (space, city_slug, pickup_by desc);
create index food_donor on food_posts (donor_id, created_at desc);

create table food_pickups (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  post_id text not null references food_posts(id) on delete cascade,
  org_id text not null references orgs(id) on delete cascade,
  claimed_by text references users(id) on delete set null,
  qty int not null check (qty between 1 and 5000),
  status text not null default 'claimed' check (status in ('claimed', 'on_way', 'picked_up', 'delivered', 'missed', 'cancelled')),
  volunteer_id text references users(id) on delete set null,
  accepted_at timestamptz,
  picked_at timestamptz,
  delivered_at timestamptz,
  people_served int check (people_served between 1 and 100000),
  note text not null default '',
  created_at timestamptz not null default now()
);
create index pickups_post on food_pickups (post_id);
create index pickups_org on food_pickups (org_id, created_at desc);
create index pickups_volunteer on food_pickups (volunteer_id, created_at desc);
create index pickups_waiting on food_pickups (space, status) where status in ('claimed', 'on_way');
create unique index pickups_one_active on food_pickups (post_id, org_id) where status in ('claimed', 'on_way', 'picked_up', 'delivered');

-- Photo bytes live in the Vault Durable Object; this row decides who may see them.
create table photos (
  id text primary key,
  space text not null references spaces(id) on delete cascade,
  org_id text references orgs(id) on delete cascade,
  uploaded_by text references users(id) on delete set null,
  ref_type text not null check (ref_type in ('pledge', 'need', 'pickup', 'delivery')),
  ref_id text not null,
  vault text not null,
  src text not null default '',
  mime text not null,
  bytes int not null default 0,
  is_public boolean not null default false,
  created_at timestamptz not null default now()
);
create index photos_ref on photos (ref_type, ref_id);
create index photos_org on photos (org_id, created_at desc);

create table inbox (
  id bigint generated always as identity primary key,
  user_id text not null references users(id) on delete cascade,
  kind text not null,
  params jsonb not null default '{}',
  link text not null default '',
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index inbox_user on inbox (user_id, id desc);
create index inbox_unread on inbox (user_id) where read_at is null;

create table rate_limits (
  bucket text primary key,
  window_start timestamptz not null,
  hits int not null
);
