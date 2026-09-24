-- F-messenger: migration 002
-- Run this ONCE in the Supabase SQL Editor AFTER supabase/schema.sql.
-- It is safe to run again (idempotent).

-- 1) Private chats: the app calls this function, but it did not exist before.
--    It returns the existing 1:1 conversation if there is one, otherwise creates it.
create or replace function public.create_private_conversation(target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  cid uuid;
begin
  if me is null then raise exception 'not authenticated'; end if;
  if target_user_id is null or target_user_id = me then raise exception 'invalid target user'; end if;
  if not exists (select 1 from public.profiles where id = target_user_id) then raise exception 'user not found'; end if;

  select c.id into cid
  from public.conversations c
  where c.is_group = false
    and exists (select 1 from public.conversation_members m where m.conversation_id = c.id and m.user_id = me)
    and exists (select 1 from public.conversation_members m where m.conversation_id = c.id and m.user_id = target_user_id)
  limit 1;

  if cid is not null then return cid; end if;

  insert into public.conversations (is_group, created_by) values (false, me) returning id into cid;
  insert into public.conversation_members (conversation_id, user_id, role)
  values (cid, me, 'member'), (cid, target_user_id, 'member');
  return cid;
end;
$$;
revoke all on function public.create_private_conversation(uuid) from public;
grant execute on function public.create_private_conversation(uuid) to authenticated;

-- 2) Read receipts with SERVER time (avoids client clock skew).
create or replace function public.mark_read(cid uuid)
returns void
language sql
security invoker
as $$
  insert into public.message_receipts (conversation_id, user_id, last_read_at)
  values (cid, auth.uid(), now())
  on conflict (conversation_id, user_id) do update set last_read_at = now();
$$;
grant execute on function public.mark_read(uuid) to authenticated;

-- 3) SECURITY FIX: the old membership policy ended with "or user_id = auth.uid()",
--    which let any user add themselves to ANY conversation (including private chats).
--    Now users can only join public groups as 'member', or become 'owner' of a group they created.
drop policy if exists "membership_insert_self" on public.conversation_members;
create policy "membership_insert_self" on public.conversation_members
for insert to authenticated
with check (
  user_id = auth.uid() and (
    (role = 'member' and exists (select 1 from public.conversations c where c.id = conversation_id and c.is_group))
    or
    (role = 'owner' and exists (select 1 from public.conversations c where c.id = conversation_id and c.is_group and c.created_by = auth.uid()))
  )
);

-- 4) Group search: groups must be visible to non-members, otherwise "join group" search finds nothing.
--    (Private chats stay visible only to their members.)
drop policy if exists "conversation_member_select" on public.conversations;
create policy "conversation_member_select" on public.conversations
for select to authenticated
using (is_group or public.is_member(id) or created_by = auth.uid());

-- 5) Let users leave a group, and let a creator roll back a group whose setup failed.
drop policy if exists "membership_delete_self" on public.conversation_members;
create policy "membership_delete_self" on public.conversation_members
for delete to authenticated using (user_id = auth.uid());

drop policy if exists "conversation_delete_creator" on public.conversations;
create policy "conversation_delete_creator" on public.conversations
for delete to authenticated using (created_by = auth.uid());

-- 6) Realtime for read receipts (the "seen" double-check).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_receipts'
  ) then
    alter publication supabase_realtime add table public.message_receipts;
  end if;
end $$;
alter table public.message_receipts replica identity full;
