const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

async function call(path: string, body: unknown, method = 'POST') {
  const response = await fetch(url + path, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: 'Bearer ' + serviceKey,
      'Content-Type': 'application/json',
    },
    body: body === null ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Cleanup request failed');
  return response.json().catch(() => null);
}

const storage = '/storage/v1/object/';
const bucket = 'journal-photos';
type Item = { id: string | null; name: string };

async function list(prefix: string, offset = 0): Promise<Item[]> {
  return call(storage + 'list/' + bucket, { prefix, offset, limit: 100, sortBy: { column: 'name', order: 'asc' } });
}

async function removePhotos(owner: string) {
  const folders = new Set<string>();
  for (let offset = 0; ; offset += 100) {
    const page = await list(owner, offset);
    for (const item of page) {
      if (item.id || !/^[0-9a-f-]{36}$/.test(item.name)) throw new Error('Unexpected storage path');
      folders.add(item.name);
    }
    if (page.length < 100) break;
  }
  for (const folder of folders) {
    await removeFolder(owner + '/' + folder);
  }
}

async function removeFolder(prefix: string) {
  for (;;) {
    const page = await list(prefix);
    if (!page.length) break;
    await call(storage + bucket, { prefixes: page.map(item => prefix + '/' + item.name) }, 'DELETE');
  }
}

function recentlyVerified(authorization: string) {
  try {
    const encoded = authorization.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    const claims = JSON.parse(atob(encoded));
    const now = Date.now() / 1000;
    return Array.isArray(claims.amr) && claims.amr.some(({ timestamp }: { timestamp: number }) =>
      Number.isFinite(timestamp) && timestamp <= now + 10 && timestamp >= now - 300);
  } catch {
    return false;
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ code: 'method' }, 405);
  const authorization = request.headers.get('Authorization') || '';
  const credentials = await fetch(url + '/auth/v1/user', { headers: { apikey: serviceKey, Authorization: authorization } });
  if (!credentials.ok) return reply({ code: 'unauthorized' }, 401);
  if (!recentlyVerified(authorization)) return reply({ code: 'reauthenticate' }, 403);
  const { id } = await credentials.json();
  const input = await request.json().catch(() => null);
  const action = input?.action;
  if (action !== 'clear' && action !== 'delete') return reply({ code: 'invalid_action' }, 400);
  try {
    const previousEpoch = await call('/rest/v1/rpc/journal_begin_cleanup', { p_owner: id, p_action: action });
    if (action === 'delete') {
      await removePhotos(id);
      await call('/auth/v1/admin/users/' + encodeURIComponent(id), { should_soft_delete: false }, 'DELETE');
      return reply({ status: 'ok' });
    }
    await removeFolder(id + '/' + previousEpoch);
    const epoch = await call('/rest/v1/rpc/journal_finish_clear', { p_owner: id, p_epoch: previousEpoch });
    if (!epoch) throw new Error('Cleanup already completed');
    return reply({ status: 'ok', epoch });
  } catch {
    return reply({ code: 'cleanup_incomplete' }, 503);
  }
});
