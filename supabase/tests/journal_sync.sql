begin;

insert into auth.users (id) values
  ('a659697e-7054-4bfe-b155-488925210c35'),
  ('a659697e-7054-4bfe-b155-488925210c36');

set local role authenticated;

do $$
declare
  owner_a uuid := 'a659697e-7054-4bfe-b155-488925210c35';
  owner_b uuid := 'a659697e-7054-4bfe-b155-488925210c36';
  photo_id text := gen_random_uuid()::text;
  epoch_a uuid;
  epoch_b uuid;
  photo_path text;
  first_version uuid := gen_random_uuid();
  deletion uuid := gen_random_uuid();
  result jsonb;
  note jsonb;
begin
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  epoch_a := (public.journal_sync_status()->>'epoch')::uuid;
  photo_path := owner_a::text || '/' || epoch_a::text || '/' || photo_id;
  assert public.journal_photo_access(photo_path, false);
  assert not public.journal_photo_access(photo_path, true);
  insert into storage.objects (bucket_id, name) values ('journal-photos', photo_path);
  note := jsonb_build_object(
    'id', 'phone-note', 'title', '周末', 'note', '测试日记', 'mood', 4,
    'tags', '["其他"]'::jsonb, 'day', '2026-12-03', 'date', '2026-12-03T08:30:00Z',
    'photos', jsonb_build_array(jsonb_build_object('id', photo_id, 'name', '照片', 'width', 800, 'height', 600))
  );
  result := public.journal_sync_push(epoch_a, 'phone-note', first_version, null, note);
  assert result->>'status' = 'ok';
  assert public.journal_sync_push(epoch_a, 'phone-note', first_version, null, note)->>'status' = 'ok';
  assert public.journal_photo_access(photo_path, true);
  assert exists (select 1 from storage.objects where name = photo_path);
  result := public.journal_sync_pull(epoch_a, 0);
  assert jsonb_array_length(result->'changes') = 1;
  assert result->'changes'->0->'entry'->>'note' = '测试日记';
  assert public.journal_sync_push(null, 'phone-note', gen_random_uuid(), first_version, note)->>'status' = 'reset';

  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  epoch_b := (public.journal_sync_status()->>'epoch')::uuid;
  assert public.journal_sync_pull(epoch_a, 0)->>'status' = 'reset';
  assert public.journal_sync_pull(epoch_b, 0)->'changes' = '[]'::jsonb;
  assert not public.journal_photo_access(photo_path, true);
  assert not public.journal_photo_access(photo_path, false);
  assert not exists (select 1 from storage.objects where name = photo_path);

  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  assert public.journal_sync_push(epoch_a, 'phone-note', gen_random_uuid(), null, note)->>'status' = 'conflict';
  assert public.journal_sync_push(epoch_a, 'phone-note', deletion, first_version, null)->>'status' = 'ok';
  assert public.journal_sync_push(epoch_a, 'phone-note', gen_random_uuid(), deletion, note)->>'status' = 'conflict';
  assert public.journal_sync_pull(epoch_a, 1)->'changes'->0->'entry' = 'null'::jsonb;
  assert not public.journal_photo_access(photo_path, true);
end;
$$;

set local role service_role;
do $$
declare
  owner_id uuid := 'a659697e-7054-4bfe-b155-488925210c35';
  before_clear uuid;
  after_clear uuid;
begin
  before_clear := public.journal_begin_cleanup(owner_id, 'clear');
  assert public.journal_begin_cleanup(owner_id, 'clear') = before_clear;
  after_clear := public.journal_finish_clear(owner_id, before_clear);
  assert after_clear <> before_clear;
end;
$$;

set local role authenticated;
do $$
declare
  status jsonb := public.journal_sync_status();
begin
  assert (status->>'blocked')::boolean = false;
  assert public.journal_sync_pull((status->>'epoch')::uuid, 0)->'changes' = '[]'::jsonb;
end;
$$;

rollback;
