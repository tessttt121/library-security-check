import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';
const columns = 'id,name,owner_name,phone,city,plan_status,total_seats,monthly_charge,expiry_date';

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function authorize() {
  const user = await getAuthenticatedUser();
  if (!user) return reply({ error: 'Unauthorized' }, 401);
  if (user.app_metadata?.role !== 'admin') return reply({ error: 'Access denied' }, 403);
  return null;
}

export async function GET() {
  try {
    const denied = await authorize();
    if (denied) return denied;
    const { data, error } = await createAdminClient().from('libraries')
      .select(columns).order('created_at', { ascending: false });
    if (error) return reply({ error: 'Unable to fetch libraries' }, 500);
    return reply({ success: true, libraries: data ?? [] });
  } catch { return reply({ error: 'Internal server error' }, 500); }
}

export async function PATCH(request: Request) {
  try {
    const denied = await authorize();
    if (denied) return denied;
    // Reject cross-origin browser mutations.
    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin) return reply({ error: 'Invalid origin' }, 403);
    if (!request.headers.get('content-type')?.includes('application/json')) return reply({ error: 'Expected JSON' }, 415);
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'Invalid request' }, 400);
    const { id, action } = body;
    if (typeof id !== 'string' || !id.trim() || id.length > 128) return reply({ error: 'Invalid library ID' }, 400);
    const supabase = createAdminClient();
    const { data: library, error: findError } = await supabase.from('libraries').select('id,expiry_date,plan_status').eq('id', id).maybeSingle();
    if (findError) return reply({ error: 'Unable to fetch library' }, 500);
    if (!library) return reply({ error: 'Library not found' }, 404);
    const updates: Record<string, string | number> = {};
    if (action === 'status') {
      if (!['active', 'inactive'].includes(body.plan_status)) return reply({ error: 'Invalid status' }, 400);
      updates.plan_status = body.plan_status;
    } else if (action === 'renew') {
      const months = body.months ?? 1;
      if (!Number.isInteger(months) || months < 1 || months > 36) return reply({ error: 'Invalid duration' }, 400);
      const today = new Date();
      const expiry = new Date(library.expiry_date ?? '');
      const base = expiry > today ? expiry : today;
      const day = base.getUTCDate();
      base.setUTCDate(1);
      base.setUTCMonth(base.getUTCMonth() + months);
      const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
      base.setUTCDate(Math.min(day, lastDay));
      updates.expiry_date = base.toISOString().slice(0, 10);
      updates.plan_status = 'active';
    } else if (action === 'edit') {
      if ('phone' in body || 'password' in body) return reply({ error: 'Use the account management API for credential changes' }, 400);
      for (const field of ['name', 'owner_name', 'city'] as const) {
        if (body[field] !== undefined) {
          if (typeof body[field] !== 'string' || !body[field].trim() || body[field].length > 200) return reply({ error: `Invalid ${field}` }, 400);
          updates[field] = body[field].trim();
        }
      }
      if (body.total_seats !== undefined) {
        if (!Number.isSafeInteger(body.total_seats) || body.total_seats < 1) return reply({ error: 'Invalid seat count' }, 400);
        updates.total_seats = body.total_seats;
      }
      if (body.monthly_charge !== undefined) {
        if (typeof body.monthly_charge !== 'number' || !Number.isFinite(body.monthly_charge) || body.monthly_charge < 0) return reply({ error: 'Invalid monthly charge' }, 400);
        updates.monthly_charge = body.monthly_charge;
      }
      if (body.expiry_date !== undefined) {
        const date = body.expiry_date;
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return reply({ error: 'Invalid expiry date' }, 400);
        updates.expiry_date = date;
      }
    } else return reply({ error: 'Invalid action' }, 400);
    if (!Object.keys(updates).length) return reply({ error: 'No changes supplied' }, 400);
    let query = supabase.from('libraries').update(updates).eq('id', id);
    if (action === 'renew') query = library.expiry_date == null ? query.is('expiry_date', null) : query.eq('expiry_date', library.expiry_date);
    const { data, error } = await query.select(columns).maybeSingle();
    if (error) return reply({ error: 'Unable to update library' }, 500);
    if (!data) return reply({ error: 'Library changed; refresh and retry' }, 409);
    return reply({ success: true, library: data });
  } catch { return reply({ error: 'Unable to process request' }, 500); }
}
