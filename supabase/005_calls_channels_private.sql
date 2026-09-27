-- F-messenger: migration 005 (run AFTER 002, 003, 004). Idempotent.
-- Voice/video call signaling, channels, private file storage.

-- =====================================================================
-- 1) Call signaling (secured by RLS: you can only signal people you have a private chat with)
-- =====================================================================
create table if not exists public.call_signals (
  id uuid primary key default gen_random_uuid(),
  call_id uuid not null,
  from_user uuid not null references public.profiles(id) on delete cascade,
  to_user uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('offer', 'answer', 'ice', 'hangup')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists call_signals_to_idx on public.call_signals (to_user, created_at);
alter table public.call_signals enable row level security;

drop policy if exists "signal_insert" on public.call_signals;
create policy "signal_insert" on public.call_signals for insert to authenticated
with check (
  from_user = auth.uid()
  and exists (
    select 1
    from public.conversation_members a
    join public.conversation_members b on b.conversation_id = a.conversation_id
    join public.conversations c on c.id = a.conversation_id
    where a.user_id = auth.uid() and b.user_id = call_signals.to_user and not c.is_group
  )
);
drop policy if exists "signal_select" on public.call_signals;
create policy "signal_select" on public.call_signals for select to authenticated using (
  to_user = auth.uid() or from_user = auth.uid()
);
drop policy if exists "signal_delete" on public.call_signals;
create policy "signal_delete" on public.call_signals for delete to authenticated using (to_user = auth.uid() or from_user = auth.uid());

-- Keep the table tiny: signals older than 10 minutes are useless.
create or replace function public.call_signals_cleanup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.call_signals where created_at < now() - interval '10 minutes';
  return new;
end $$;
drop trigger if exists call_signals_cleanup_trg on public.call_signals;
create trigger call_signals_cleanup_trg before insert on public.call_signals for each row execute procedure public.call_signals_cleanup();

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'call_signals') then
    alter publication supabase_realtime add table public.call_signals;
  end if;
end $$;

-- =====================================================================
-- 2) Channels = groups where only admins post, and subscribers cannot see each other
-- =====================================================================
alter table public.conversations add column if not exists is_channel boolean not null default false;

create or replace function public.update_group(cid uuid, new_title text, new_avatar text, new_admins_only boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid, auth.uid()) then raise exception 'forbidden'; end if;
  if length(trim(coalesce(new_title, ''))) = 0 then raise exception 'group name is required'; end if;
  update public.conversations
     set title = trim(new_title), avatar_url = new_avatar, admins_only = (coalesce(new_admins_only, false) or is_channel)
   where id = cid and is_group;
end $$;

drop policy if exists "membership_select" on public.conversation_members;
create policy "membership_select" on public.conversation_members for select to authenticated
using (
  user_id = auth.uid()
  or public.is_admin(conversation_id)
  or (public.is_member(conversation_id) and not coalesce((select c.is_channel from public.conversations c where c.id = conversation_id), false))
);

create or replace function public.conversation_member_count(cid uuid)
returns integer language sql stable security definer set search_path = public as $$
  select count(*)::int from public.conversation_members where conversation_id = cid;
$$;
grant execute on function public.conversation_member_count(uuid) to authenticated;

-- =====================================================================
-- 3) Private file storage (new uploads). Old public files keep working.
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-private', 'chat-private', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

create index if not exists messages_private_attachment_idx on public.messages (attachment_url) where attachment_url like 'private:%';

drop policy if exists "chat_private_insert_own" on storage.objects;
create policy "chat_private_insert_own" on storage.objects for insert to authenticated
with check (bucket_id = 'chat-private' and (storage.foldername(name))[1] = auth.uid()::text);

-- You can read a private file if you uploaded it, or if it is attached to a message in a conversation you belong to.
drop policy if exists "chat_private_select_member" on storage.objects;
create policy "chat_private_select_member" on storage.objects for select to authenticated
using (
  bucket_id = 'chat-private' and (
    (storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.messages m where m.attachment_url = 'private:' || storage.objects.name and public.is_member(m.conversation_id))
  )
);

drop policy if exists "chat_private_delete_own" on storage.objects;
create policy "chat_private_delete_own" on storage.objects for delete to authenticated
using (bucket_id = 'chat-private' and owner_id = auth.uid()::text);
