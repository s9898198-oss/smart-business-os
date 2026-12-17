-- One outbound attempt per failed provider post and account, including while the response is unknown.
create table public.social_post_retries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  post_id uuid not null,
  account_id uuid not null,
  original_external_id text not null,
  account_external_id text not null,
  source_external_id text not null,
  remote_id text,
  created_at timestamptz not null default now(),
  unique (tenant_id, source_external_id, account_id),
  foreign key (post_id, account_id) references public.social_post_targets(post_id, account_id) on delete cascade,
  foreign key (tenant_id, post_id) references public.social_posts(tenant_id, id) on delete cascade,
  foreign key (tenant_id, account_id) references public.social_accounts(tenant_id, id) on delete cascade
);
create index social_retries_by_target on public.social_post_retries(post_id, account_id, created_at desc);
alter table public.social_post_retries enable row level security;
revoke all on public.social_post_retries from anon, authenticated;
grant select on public.social_post_retries to authenticated;
grant all on public.social_post_retries to service_role;
create policy social_retries_read on public.social_post_retries for select to authenticated
  using (public.can_use_module(tenant_id, 'social'));
