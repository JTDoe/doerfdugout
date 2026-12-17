-- DoerfDugout Supabase Draft Vault schema
-- Run once in Supabase SQL Editor. The app's Netlify Function uses the service-role
-- key server-side; never expose that key in browser code.
create table if not exists public.dd_draft_vault_cards (
  id text primary key,
  card_data jsonb not null,
  photo_refs jsonb not null default '[]'::jsonb,
  status text not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists dd_draft_vault_cards_updated_at_idx
  on public.dd_draft_vault_cards (updated_at desc);
alter table public.dd_draft_vault_cards enable row level security;
-- No anon/authenticated policies: access is exclusively through the server-side service role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dd-draft-vault', 'dd-draft-vault', false, 15728640, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false, file_size_limit=15728640,
  allowed_mime_types=array['image/jpeg','image/png','image/webp'];
