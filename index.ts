import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Authentication required' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: 'Server configuration is incomplete' }, 500);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) return json({ error: 'Invalid session' }, 401);
  const actor = authData.user;

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: adminRow, error: adminError } = await adminClient
    .from('admin_users').select('role').eq('user_id', actor.id).maybeSingle();
  if (adminError) return json({ error: 'Could not verify admin role' }, 500);
  if (!adminRow || !['owner', 'admin'].includes(adminRow.role)) {
    return json({ error: 'Forbidden' }, 403);
  }

  let payload: Record<string, unknown>;
  try { payload = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const action = payload.action;

  if (action === 'list_users') {
    const { data: userDataRows, error: dataError } = await adminClient
      .from('user_data').select('user_id,data,updated_at').limit(1000);
    if (dataError) return json({ error: 'Could not load user data' }, 500);
    const dataById = new Map((userDataRows || []).map((row: any) => [row.user_id, row]));
    const { data: usersResult, error: usersError } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (usersError) return json({ error: 'Could not load users' }, 500);
    const users = usersResult.users.map((u) => {
      const row: any = dataById.get(u.id);
      const coins = Number(row?.data?.gamification?.coins ?? 0);
      return {
        id: u.id,
        email: u.email ?? '',
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at,
        coins: Number.isFinite(coins) ? Math.max(0, Math.floor(coins)) : 0,
        has_data: Boolean(row),
        updated_at: row?.updated_at ?? null,
      };
    });
    return json({ users, total: users.length, truncated: usersResult.users.length === 1000 });
  }

  if (action === 'adjust_coins') {
    const targetUserId = String(payload.targetUserId || '');
    const delta = Number(payload.delta);
    const reason = String(payload.reason || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      return json({ error: 'Invalid target user ID' }, 400);
    }
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000) {
      return json({ error: 'Delta must be a non-zero integer up to 100000 in absolute value' }, 400);
    }
    if (reason.length < 3 || reason.length > 300) return json({ error: 'Reason must be 3-300 characters' }, 400);

    const { data: newBalance, error: rpcError } = await adminClient.rpc('admin_adjust_masscoin', {
      p_actor_user_id: actor.id,
      p_target_user_id: targetUserId,
      p_delta: delta,
      p_reason: reason,
    });
    if (rpcError) return json({ error: rpcError.message }, 400);
    return json({ success: true, userId: targetUserId, balance: newBalance });
  }

  if (action === 'list_audit') {
    const { data, error } = await adminClient.from('admin_audit_log')
      .select('id,actor_user_id,target_user_id,action,delta,reason,details,created_at')
      .order('created_at', { ascending: false }).limit(100);
    if (error) return json({ error: 'Could not load audit log' }, 500);
    return json({ entries: data || [] });
  }

  return json({ error: 'Unknown action' }, 400);
});
