-- F-messenger: migration 003 (run AFTER schema.sql and 002_improvements.sql). Idempotent.

-- ===== New columns =====
alter table public.profiles      add column if not exists last_seen_at timestamptz;
alter table public.profiles      add column if not exists show_online boolean not null default true;
alter table public.conversations add column if not exists avatar_url text;
alter table public.conversations add column if not exists admins_only boolean not null default false;
alter table public.messages      add column if not exists attachment_size bigint;

-- ===== Role helpers =====
create or replace function public.member_role(cid uuid, uid uuid default auth.uid())
returns text language sql stable security definer set search_path = public as $$
  select role from public.conversation_members where conversation_id = cid and user_id = uid;
$$;

create or replace function public.is_admin(cid uuid, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role(cid, uid) in ('owner', 'admin'), false);
$$;

-- ===== Group management (all checks happen inside the database) =====
create or replace function public.add_group_member(cid uuid, uid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.conversations where id = cid and is_group) then raise exception 'not a group'; end if;
  if not public.is_admin(cid, auth.uid()) then raise exception 'forbidden'; end if;
  if not exists (select 1 from public.profiles where id = uid) then raise exception 'user not found'; end if;
  insert into public.conversation_members (conversation_id, user_id, role) values (cid, uid, 'member') on conflict do nothing;
end $$;

create or replace function public.remove_group_member(cid uuid, uid uuid)
returns void language plpgsql security definer set search_path = public as $$
declare caller text := public.member_role(cid, auth.uid()); target text := public.member_role(cid, uid);
begin
  if coalesce(caller, '') not in ('owner', 'admin') then raise exception 'forbidden'; end if;
  if target is null then return; end if;
  if target = 'owner' then raise exception 'cannot remove the owner'; end if;
  if target = 'admin' and caller <> 'owner' then raise exception 'only the owner can remove admins'; end if;
  delete from public.conversation_members where conversation_id = cid and user_id = uid;
end $$;

create or replace function public.set_member_role(cid uuid, uid uuid, new_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if public.member_role(cid, auth.uid()) is distinct from 'owner' then raise exception 'only the owner can change roles'; end if;
  if new_role not in ('admin', 'member') then raise exception 'invalid role'; end if;
  if public.member_role(cid, uid) is null or public.member_role(cid, uid) = 'owner' then raise exception 'invalid target'; end if;
  update public.conversation_members set role = new_role where conversation_id = cid and user_id = uid;
end $$;

create or replace function public.update_group(cid uuid, new_title text, new_avatar text, new_admins_only boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid, auth.uid()) then raise exception 'forbidden'; end if;
  if length(trim(coalesce(new_title, ''))) = 0 then raise exception 'group name is required'; end if;
  update public.conversations
     set title = trim(new_title), avatar_url = new_avatar, admins_only = coalesce(new_admins_only, false)
   where id = cid and is_group;
end $$;

-- Internal helper: remove a user from a group; hands ownership over or deletes an empty group.
create or replace function public._leave_group(cid uuid, uid uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r text; nxt uuid;
begin
  select role into r from public.conversation_members where conversation_id = cid and user_id = uid;
  if r is null then return; end if;
  delete from public.conversation_members where conversation_id = cid and user_id = uid;
  if not exists (select 1 from public.conversation_members where conversation_id = cid) then
    delete from public.conversations where id = cid;
    return;
  end if;
  if r = 'owner' then
    select user_id into nxt from public.conversation_members where conversation_id = cid order by (role = 'admin') desc, joined_at asc limit 1;
    update public.conversation_members set role = 'owner' where conversation_id = cid and user_id = nxt;
  end if;
end $$;
revoke all on function public._leave_group(uuid, uuid) from public, anon, authenticated;

create or replace function public.leave_group(cid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.conversations where id = cid and is_group) then raise exception 'not a group'; end if;
  perform public._leave_group(cid, auth.uid());
end $$;

create or replace function public.delete_group(cid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if public.member_role(cid, auth.uid()) is distinct from 'owner' then raise exception 'only the owner can delete the group'; end if;
  delete from public.conversations where id = cid and is_group;
end $$;

-- Leaving must go through leave_group() so ownership is handled.
drop policy if exists "membership_delete_self" on public.conversation_members;

-- ===== "Admins only" groups: enforce on the server =====
drop policy if exists "message_insert_member" on public.messages;
create policy "message_insert_member" on public.messages
for insert to authenticated
with check (
  sender_id = auth.uid()
  and public.is_member(conversation_id, auth.uid())
  and (
    not coalesce((select c.admins_only from public.conversations c where c.id = conversation_id), false)
    or public.is_admin(conversation_id, auth.uid())
  )
);

-- ===== Anti-spam: max 15 messages per 10 seconds per user =====
create index if not exists messages_sender_created_idx on public.messages (sender_id, created_at desc);
create or replace function public.messages_rate_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.messages where sender_id = new.sender_id and created_at > now() - interval '10 seconds') >= 15 then
    raise exception 'rate_limit: too many messages';
  end if;
  return new;
end $$;
drop trigger if exists messages_rate_limit_trg on public.messages;
create trigger messages_rate_limit_trg before insert on public.messages for each row execute procedure public.messages_rate_limit();

-- ===== Usernames can now change, so login/registration look them up here =====
create or replace function public.email_for_username(u text)
returns text language sql stable security definer set search_path = public, auth as $$
  select au.email::text from auth.users au join public.profiles p on p.id = au.id
   where lower(p.username) = lower(u) and au.email like '%@f-messenger.local' limit 1;
$$;
grant execute on function public.email_for_username(text) to anon, authenticated;

create or replace function public.username_available(u text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where lower(username) = lower(u));
$$;
grant execute on function public.username_available(text) to anon, authenticated;

-- ===== Delete my account (messages are deleted; groups I own are handed over) =====
create or replace function public.delete_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare me uuid := auth.uid(); g record;
begin
  if me is null then raise exception 'not authenticated'; end if;
  for g in select m.conversation_id from public.conversation_members m join public.conversations c on c.id = m.conversation_id where m.user_id = me and c.is_group loop
    perform public._leave_group(g.conversation_id, me);
  end loop;
  delete from auth.users where id = me;
end $$;
grant execute on function public.delete_account() to authenticated;

-- ===== Storage: enforce the 20 MB limit at the bucket level too =====
update storage.buckets set file_size_limit = 20971520 where id = 'chat-files';
