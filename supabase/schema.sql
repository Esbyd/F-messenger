create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'کاربر',
  username text unique,
  avatar_url text,
  bio text default '',
  created_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  is_group boolean not null default false,
  title text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid references public.conversations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  role text not null default 'member' check(role in ('owner','admin','member')),
  joined_at timestamptz not null default now(),
  primary key(conversation_id,user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null default '',
  reply_to uuid references public.messages(id) on delete set null,
  attachment_url text,
  attachment_name text,
  attachment_type text,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz
);

create table if not exists public.message_receipts (
  conversation_id uuid references public.conversations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key(conversation_id,user_id)
);

create index if not exists messages_conversation_created_idx on public.messages(conversation_id,created_at desc);
create index if not exists conversation_members_user_idx on public.conversation_members(user_id);

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.message_receipts enable row level security;

create or replace function public.is_member(cid uuid, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.conversation_members where conversation_id=cid and user_id=uid); $$;

create policy "profile_select_auth" on public.profiles for select to authenticated using (true);
create policy "profile_update_self" on public.profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());

drop policy if exists "conversation_member_select" on public.conversations;
create policy "conversation_member_select" on public.conversations for select to authenticated using(public.is_member(id) or created_by=auth.uid());
create policy "conversation_create" on public.conversations for insert to authenticated with check(created_by=auth.uid());

create policy "membership_select" on public.conversation_members for select to authenticated using(public.is_member(conversation_id));
create policy "membership_insert_self" on public.conversation_members for insert to authenticated with check(user_id=auth.uid() and public.is_member(conversation_id,auth.uid()) or user_id=auth.uid());

create policy "message_select_member" on public.messages for select to authenticated using(public.is_member(conversation_id));
drop policy if exists "message_insert_member" on public.messages;
create policy "message_insert_member" on public.messages for insert to authenticated with check(sender_id=auth.uid() and public.is_member(conversation_id,auth.uid()));
create policy "message_update_sender" on public.messages for update to authenticated using(sender_id=auth.uid()) with check(sender_id=auth.uid());
create policy "message_delete_sender" on public.messages for delete to authenticated using(sender_id=auth.uid());

create policy "receipt_select_member" on public.message_receipts for select to authenticated using(public.is_member(conversation_id));
create policy "receipt_upsert_self" on public.message_receipts for insert to authenticated with check(user_id=auth.uid() and public.is_member(conversation_id));
create policy "receipt_update_self" on public.message_receipts for update to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 insert into public.profiles(id,display_name,username) values(new.id,coalesce(new.raw_user_meta_data->>'name','کاربر'),nullif(new.raw_user_meta_data->>'username','')) on conflict(id) do nothing;
 return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();

insert into storage.buckets(id,name,public) values('chat-files','chat-files',true) on conflict(id) do nothing;

create policy "chat_files_insert_own" on storage.objects for insert to authenticated
with check(bucket_id='chat-files' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "chat_files_read_auth" on storage.objects for select to authenticated
using(bucket_id='chat-files');
create policy "chat_files_delete_own" on storage.objects for delete to authenticated
using(bucket_id='chat-files' and owner_id=auth.uid()::text);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;
END $$;

ALTER TABLE public.messages REPLICA IDENTITY FULL;
