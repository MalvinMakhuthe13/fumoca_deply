-- ═══════════════════════════════════════════════════════════════════════════
-- Migration: embed interaction counts (proof for clients that the 3D works)
-- ─────────────────────────────────────────────────────────────────────────────
-- The embed player counts what visitors do on a client's website: open a part
-- (interact), explode the product, tap the client's button (cta), stay 30 s
-- (engaged). Studio shows the totals next to the embed's views.
--
-- • Visitors can only ADD events, through record_embed_event, for an embed
--   that exists, with a known kind. They cannot read or change anything.
-- • Only the owner of the NIF reads the totals (embed_stats checks auth.uid()).
-- • No personal data is stored: an embed, a kind and a time.
--
-- Not applied automatically. Run it in the Supabase SQL editor when approved.
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.embed_events (
  id          bigserial primary key,
  embed_id    uuid not null references public.embeds(id) on delete cascade,
  kind        text not null check (kind in ('interact', 'explode', 'cta', 'engaged')),
  created_at  timestamptz not null default now()
);
create index if not exists idx_embed_events_embed_kind on public.embed_events (embed_id, kind);

alter table public.embed_events enable row level security;
-- no policies: nobody reads or writes the table directly; only through the functions below
revoke all on public.embed_events from anon, authenticated;

create or replace function public.record_embed_event(p_token uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare e uuid;
begin
  if p_kind not in ('interact', 'explode', 'cta', 'engaged') then return; end if;
  select id into e from public.embeds where token = p_token;
  if e is null then return; end if;
  -- a simple flood guard: at most 600 events per embed per minute
  if (select count(*) from public.embed_events where embed_id = e and created_at > now() - interval '1 minute') >= 600 then return; end if;
  insert into public.embed_events (embed_id, kind) values (e, p_kind);
end;
$$;
grant execute on function public.record_embed_event(uuid, text) to anon, authenticated;

create or replace function public.embed_stats(p_token uuid)
returns table (views integer, interactions bigint, explodes bigint, cta_clicks bigint, engaged bigint)
language sql
security definer
set search_path = public
as $$
  select em.view_count,
         count(*) filter (where ev.kind = 'interact'),
         count(*) filter (where ev.kind = 'explode'),
         count(*) filter (where ev.kind = 'cta'),
         count(*) filter (where ev.kind = 'engaged')
  from public.embeds em
  join public.nif_files n on n.id = em.splat_id and n.user_id = auth.uid()
  left join public.embed_events ev on ev.embed_id = em.id
  where em.token = p_token
  group by em.view_count;
$$;
revoke all on function public.embed_stats(uuid) from public, anon;
grant execute on function public.embed_stats(uuid) to authenticated;
