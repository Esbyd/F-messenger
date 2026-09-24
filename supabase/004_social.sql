-- F-messenger: migration 004 (run AFTER 002 and 003). Idempotent.
-- Reactions, pinned messages, forwarding, group invite links.

-- ===== Reactions =====
create table if not exists public.message_reactions (
  message_id uuid not null references public.messages(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);
create index if not exists message_reactions_conv_idx on public.message_reactions (conversation_id);
alter table public.message_reactions enable row level security;

drop policy if exists "reaction_select_member" on public.message_reactions;
create policy "reaction_select_member" on public.message_reactions for select to authenticated
using (public.is_member(conversation_id));

drop policy if exists "reaction_insert_self" on public.message_reactions;
create policy "reaction_insert_self" on public.message_reactions for insert to authenticated
with check (
  user_id = auth.uid()
  and public.is_member(conversation_id)
  and exists (select 1 from public.messages m where m.id = message_reactions.message_id and m.conversation_id = message_reactions.conversation_id)
);

drop policy if exists "reaction_delete_self" on public.message_reactions;
create policy "reaction_delete_self" on public.message_reactions for delete to authenticated
using (user_id = auth.uid());

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reactions') then
    alter publication supabase_realtime add table public.message_reactions;
  end if;
end $$;
alter table public.message_reactions replica identity full;

-- ===== Forwarded messages =====
alter table public.messages add column if not exists forwarded_from text;

-- ===== Pinned message (one per conversation) =====
alter table public.conversations add column if not exists pinned_message_id uuid references public.messages(id) on delete set null;

create or replace function public.pin_message(cid uuid, mid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(cid, auth.uid()) then raise exception 'forbidden'; end if;
  if (select is_group from public.conversations where id = cid) and not public.is_admin(cid, auth.uid()) then
    raise exception 'only admins can pin messages in groups';
  end if;
  if mid is not null and not exists (select 1 from public.messages where id = mid and conversation_id = cid) then
    raise exception 'message is not in this conversation';
  end if;
  update public.conversations set pinned_message_id = mid where id = cid;
end $$;

-- ===== Invite links (codes live in their own table so normal users can never read them) =====
create table if not exists public.group_invites (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  code text not null unique,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.group_invites enable row level security;
drop policy if exists "invite_select_admin" on public.group_invites;
create policy "invite_select_admin" on public.group_invites for select to authenticated
using (public.is_admin(conversation_id));

create or replace function public.create_invite(cid uuid)
returns text language plpgsql security definer set search_path = public as $$
declare c text := replace(gen_random_uuid()::text, '-', '');
begin
  if not exists (select 1 from public.conversations where id = cid and is_group) then raise exception 'not a group'; end if;
  if not public.is_admin(cid, auth.uid()) then raise exception 'forbidden'; end if;
  insert into public.group_invites (conversation_id, code, created_by) values (cid, c, auth.uid())
  on conflict (conversation_id) do update set code = excluded.code, created_by = excluded.created_by, created_at = now();
  return c;
end $$;

create or replace function public.revoke_invite(cid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid, auth.uid()) then raise exception 'forbidden'; end if;
  delete from public.group_invites where conversation_id = cid;
end $$;

create or replace function public.join_by_invite(invite_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  select gi.conversation_id into cid from public.group_invites gi where gi.code = invite_code;
  if cid is null then raise exception 'invalid invite'; end if;
  insert into public.conversation_members (conversation_id, user_id, role) values (cid, auth.uid(), 'member') on conflict do nothing;
  return cid;
end $$;
