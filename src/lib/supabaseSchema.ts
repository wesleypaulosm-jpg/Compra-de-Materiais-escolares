export interface SupabaseTableCheck {
  table: 'users' | 'invites' | 'shared_workspaces' | 'workspaces' | 'orders';
  exists: boolean;
  error?: string;
}

export interface SupabaseStatusResponse {
  configured: boolean;
  connected: boolean;
  tablesReady: boolean;
  projectHost: string | null;
  missingTables: string[];
  tableChecks: SupabaseTableCheck[];
  message: string;
  serviceRoleReady?: boolean;
  serviceRoleInvalid?: boolean;
}

export const SUPABASE_REQUIRED_TABLES = [
  'users',
  'invites',
  'shared_workspaces',
  'workspaces',
  'orders',
] as const;

export const SUPABASE_SETUP_SQL = `-- Execute este script no SQL Editor do seu projeto Supabase (SQL Editor -> New query -> Run)
-- Ele cria as tabelas principais do Lista Coletiva (usuários, pré-cadastros, listas e pedidos)

create table if not exists public.users (
  uid text primary key,
  display_name text not null,
  email text not null unique,
  role text not null default 'usuario' check (role in ('admin_pleno', 'admin_secundario', 'usuario')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.invites (
  id text primary key,
  email text not null,
  display_name text not null,
  role text not null default 'usuario' check (role in ('admin_secundario', 'usuario')),
  created_by text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.shared_workspaces (
  id text primary key,
  updated_by text not null,
  active_list_id text not null,
  lists jsonb not null default '[]'::jsonb,
  discount_config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.workspaces (
  owner_id text primary key,
  active_list_id text not null,
  lists jsonb not null default '[]'::jsonb,
  discount_config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.orders (
  id text primary key,
  owner_id text not null,
  owner_name text not null,
  owner_email text not null,
  level_key text not null check (level_key in ('infantil', 'fund1', 'fund2', 'medio', 'personalizado')),
  level_label text not null,
  people_count integer not null default 1 check (people_count >= 1 and people_count <= 10000),
  items_count integer not null default 0 check (items_count >= 0),
  units_count integer not null default 0 check (units_count >= 0),
  unit_list_price numeric(12, 2) not null default 0,
  discount_percent numeric(5, 2) not null default 0,
  final_total_price numeric(14, 2) not null default 0,
  status text not null default 'pendente' check (status in ('pendente', 'confirmado', 'pago', 'entregue')),
  notes text not null default '',
  items_summary text not null default '',
  levels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_orders_owner_id on public.orders (owner_id);
create index if not exists idx_orders_status on public.orders (status);
create index if not exists idx_invites_email on public.invites (email);

-- RLS habilitado com políticas para acesso via servidor (/api/supabase/*).
-- Se configurar SUPABASE_SERVICE_ROLE_KEY nos Secrets do servidor, você pode remover as políticas "anon" abaixo.
alter table public.users enable row level security;
alter table public.invites enable row level security;
alter table public.shared_workspaces enable row level security;
alter table public.workspaces enable row level security;
alter table public.orders enable row level security;

drop policy if exists "listacoletiva_users_api" on public.users;
create policy "listacoletiva_users_api" on public.users for all to anon, authenticated using (true) with check (true);

drop policy if exists "listacoletiva_invites_api" on public.invites;
create policy "listacoletiva_invites_api" on public.invites for all to anon, authenticated using (true) with check (true);

drop policy if exists "listacoletiva_shared_workspaces_api" on public.shared_workspaces;
create policy "listacoletiva_shared_workspaces_api" on public.shared_workspaces for all to anon, authenticated using (true) with check (true);

drop policy if exists "listacoletiva_workspaces_api" on public.workspaces;
create policy "listacoletiva_workspaces_api" on public.workspaces for all to anon, authenticated using (true) with check (true);

drop policy if exists "listacoletiva_orders_api" on public.orders;
create policy "listacoletiva_orders_api" on public.orders for all to anon, authenticated using (true) with check (true);

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.users, public.invites, public.shared_workspaces, public.workspaces, public.orders to anon, authenticated, service_role;

notify pgrst, 'reload schema';
`;
