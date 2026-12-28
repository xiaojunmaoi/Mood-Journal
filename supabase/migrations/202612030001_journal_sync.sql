create table public.journal_sync_accounts (
  owner uuid primary key references auth.users(id) on delete cascade,
  epoch uuid not null default gen_random_uuid(),
  cursor bigint not null default 0,
  cleanup text check (cleanup in ('clear', 'delete'))
);

create table public.journal_sync_entries (
  owner uuid not null references public.journal_sync_accounts(owner) on delete cascade,
  id text not null,
  version uuid not null,
  cursor bigint not null,
  entry jsonb,
  primary key (owner, id),
  unique (owner, cursor)
);

create table public.journal_sync_operations (
  owner uuid not null references public.journal_sync_accounts(owner) on delete cascade,
  version uuid not null,
  primary key (owner, version)
);

alter table public.journal_sync_accounts enable row level security;
alter table public.journal_sync_entries enable row level security;
alter table public.journal_sync_operations enable row level security;
revoke all on public.journal_sync_accounts, public.journal_sync_entries,
  public.journal_sync_operations from public, anon, authenticated;

create function public.journal_sync_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account public.journal_sync_accounts;
begin
  if not exists (select 1 from auth.users where id = auth.uid()) then
    return jsonb_build_object('deleted', true);
  end if;
  insert into public.journal_sync_accounts (owner) values (auth.uid()) on conflict do nothing;
  select * into strict account from public.journal_sync_accounts where owner = auth.uid();
  return jsonb_build_object('epoch', account.epoch, 'blocked', account.cleanup is not null);
end;
$$;

create function public.journal_sync_pull(p_epoch uuid, p_after bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account public.journal_sync_accounts;
  changes jsonb;
begin
  select * into strict account from public.journal_sync_accounts where owner = auth.uid() for share;
  if account.epoch is distinct from p_epoch or account.cleanup is not null then
    return jsonb_build_object('status', 'reset');
  end if;
  select coalesce(jsonb_agg(to_jsonb(page) order by page.cursor), '[]'::jsonb) into changes
    from (
      select id, version, cursor, entry from public.journal_sync_entries
        where owner = account.owner and cursor > p_after order by cursor limit 24
    ) page;
  return jsonb_build_object('status', 'ok', 'changes', changes);
end;
$$;

create function public.journal_sync_push(
  p_epoch uuid, p_id text, p_version uuid, p_base uuid, p_entry jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account public.journal_sync_accounts;
  existing public.journal_sync_entries;
  photo jsonb;
begin
  -- Serialize an account's writes so a pull cursor never passes an uncommitted write.
  select * into strict account from public.journal_sync_accounts where owner = auth.uid() for update;
  if account.epoch is distinct from p_epoch or account.cleanup is not null then
    return jsonb_build_object('status', 'reset');
  end if;
  if exists (select 1 from public.journal_sync_operations
             where owner = account.owner and version = p_version) then
    return jsonb_build_object('status', 'ok');
  end if;
  if p_id is null or length(p_id) not between 1 and 200 or p_version is null then
    raise exception 'Invalid journal operation';
  end if;
  select * into existing from public.journal_sync_entries where owner = account.owner and id = p_id;
  if existing.version is distinct from p_base
     or (existing.version is not null and existing.entry is null and p_entry is not null) then
    return jsonb_build_object('status', 'conflict', 'version', existing.version, 'entry', existing.entry);
  end if;
  if p_entry is not null then
    if jsonb_typeof(p_entry) is distinct from 'object' or p_entry->>'id' is distinct from p_id
       or jsonb_typeof(p_entry->'title') is distinct from 'string' or length(p_entry->>'title') > 40
       or jsonb_typeof(p_entry->'note') is distinct from 'string' or length(p_entry->>'note') > 5000
       or jsonb_typeof(p_entry->'tags') is distinct from 'array'
       or jsonb_typeof(p_entry->'photos') is distinct from 'array'
       or octet_length(p_entry::text) > 60000
       or coalesce(p_entry->>'day', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or coalesce(p_entry->>'date', '') !~ '^\d{4}-\d{2}-\d{2}'
       or p_entry->>'mood' is not null and p_entry->>'mood' !~ '^[1-5]$' then
      raise exception 'Invalid journal record';
    end if;
    if jsonb_array_length(p_entry->'photos') > 9 or jsonb_array_length(p_entry->'tags') > 7
       or not (p_entry->'tags' <@ '["学业","工作","人际","家庭","睡眠","身体","其他"]'::jsonb)
       or (p_entry->>'mood' is null and p_entry->>'note' = '' and p_entry->'photos' = '[]'::jsonb) then
      raise exception 'Invalid journal contents';
    end if;
    perform (p_entry->>'day')::date, (p_entry->>'date')::timestamptz;
    for photo in select value from jsonb_array_elements(p_entry->'photos') loop
      if coalesce(photo->>'id', '') !~ '^[0-9a-f-]{36}$'
         or coalesce(photo->>'width', '') !~ '^[1-9][0-9]{0,4}$'
         or coalesce(photo->>'height', '') !~ '^[1-9][0-9]{0,4}$'
         or length(coalesce(photo->>'name', '')) > 200
         or not exists (select 1 from storage.objects where bucket_id = 'journal-photos'
             and name = account.owner::text || '/' || account.epoch::text || '/' || (photo->>'id')) then
        raise exception 'Invalid journal photo';
      end if;
    end loop;
  end if;

  insert into public.journal_sync_entries (owner, id, version, cursor, entry)
    values (account.owner, p_id, p_version, account.cursor + 1, p_entry)
    on conflict (owner, id) do update set version = excluded.version,
      cursor = excluded.cursor, entry = excluded.entry;
  insert into public.journal_sync_operations (owner, version) values (account.owner, p_version);
  update public.journal_sync_accounts set cursor = cursor + 1 where owner = account.owner;
  return jsonb_build_object('status', 'ok');
end;
$$;

create function public.journal_photo_access(p_name text, p_read boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.journal_sync_accounts account
    where account.owner = auth.uid() and account.cleanup is null
      and p_name = account.owner::text || '/' || account.epoch::text || '/' || split_part(p_name, '/', 3)
      and split_part(p_name, '/', 3) ~ '^[0-9a-f-]{36}$'
      and (not p_read or exists (
        select 1 from public.journal_sync_entries journal
        where journal.owner = account.owner
          and journal.entry->'photos' @> jsonb_build_array(jsonb_build_object('id', split_part(p_name, '/', 3)))
      ))
  );
$$;

create function public.journal_begin_cleanup(p_owner uuid, p_action text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  cleanup_epoch uuid;
begin
  if p_action is null or p_action not in ('clear', 'delete') then
    raise exception 'Invalid cleanup action';
  end if;
  insert into public.journal_sync_accounts (owner, cleanup) values (p_owner, p_action)
    on conflict (owner) do update set cleanup = excluded.cleanup
      where journal_sync_accounts.cleanup is null or journal_sync_accounts.cleanup = excluded.cleanup
    returning epoch into cleanup_epoch;
  if cleanup_epoch is null then raise exception 'Another cleanup is in progress'; end if;
  delete from public.journal_sync_entries where owner = p_owner;
  delete from public.journal_sync_operations where owner = p_owner;
  return cleanup_epoch;
end;
$$;

create function public.journal_finish_clear(p_owner uuid, p_epoch uuid) returns uuid
language sql security definer set search_path = '' as $$
  update public.journal_sync_accounts set epoch = gen_random_uuid(), cursor = 0, cleanup = null
    where owner = p_owner and epoch = p_epoch and cleanup = 'clear' returning epoch;
$$;

revoke execute on function public.journal_sync_status(), public.journal_sync_pull(uuid, bigint),
  public.journal_sync_push(uuid, text, uuid, uuid, jsonb), public.journal_photo_access(text, boolean),
  public.journal_begin_cleanup(uuid, text), public.journal_finish_clear(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.journal_sync_status(), public.journal_sync_pull(uuid, bigint),
  public.journal_sync_push(uuid, text, uuid, uuid, jsonb), public.journal_photo_access(text, boolean)
  to authenticated;
grant execute on function public.journal_begin_cleanup(uuid, text), public.journal_finish_clear(uuid, uuid) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('journal-photos', 'journal-photos', false, 20971520, array['image/jpeg','image/png','image/webp']);

create policy "Upload photos to the active account"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'journal-photos' and public.journal_photo_access(name, false));

create policy "Read photos referenced by the active account"
  on storage.objects for select to authenticated
  using (bucket_id = 'journal-photos' and public.journal_photo_access(name, true));
