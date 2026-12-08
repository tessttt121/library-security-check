
import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

function reply(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

const validPassword = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length >= 12 &&
  v.length <= 128;

const validText = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.trim().length > 0 &&
  v.length <= 200;

function libraryEmail(phone: string) {
  return `library-${phone.trim()}@accounts.example.invalid`;
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();

    if (!user) {
      return reply({ error: 'Unauthorized' }, 401);
    }

    if (user.app_metadata.role !== 'admin') {
      return reply({ error: 'Access denied' }, 403);
    }

    if (
      request.headers.get('origin') !==
      new URL(request.url).origin
    ) {
      return reply({ error: 'Invalid origin' }, 403);
    }

    if (
      !request.headers
        .get('content-type')
        ?.includes('application/json')
    ) {
      return reply({ error: 'Expected JSON' }, 415);
    }

    const body = await request.json();

    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    ) {
      return reply({ error: 'Invalid request' }, 400);
    }

    const db = createAdminClient();

    if (!validPassword(body.password)) {
      return reply({
        error: 'Password must contain 12-128 characters',
      }, 400);
    }

    // REGISTER NEW LIBRARY

    if (body.action === 'register') {
      const {
        name,
        owner_name,
        city,
        phone,
        total_seats,
        monthly_charge,
        expiry_date,
        password,
      } = body;

      if (
        !validText(name) ||
        !validText(owner_name) ||
        !validText(city) ||
        typeof phone !== 'string' ||
        !/^[6-9]\d{9}$/.test(phone.trim())
      ) {
        return reply({
          error: 'Invalid library details',
        }, 400);
      }

      const mobile = phone.trim();

      if (
        !Number.isSafeInteger(total_seats) ||
        total_seats < 1 ||
        typeof monthly_charge !== 'number' ||
        !Number.isFinite(monthly_charge) ||
        monthly_charge < 0
      ) {
        return reply({
          error: 'Invalid seats or charge',
        }, 400);
      }

      if (
        typeof expiry_date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(expiry_date) ||
        !Number.isFinite(Date.parse(expiry_date)) ||
        new Date(expiry_date)
          .toISOString()
          .slice(0, 10) !== expiry_date
      ) {
        return reply({
          error: 'Invalid expiry date',
        }, 400);
      }

      // CHECK DUPLICATE MOBILE NUMBER

      const existing = await db
        .from('libraries')
        .select('id')
        .eq('phone', mobile)
        .maybeSingle();

      if (existing.error) {
        return reply({
          error: 'Unable to verify phone',
        }, 500);
      }

      if (existing.data) {
        return reply({
          error: 'Mobile number already registered',
        }, 409);
      }

      // CREATE SUPABASE AUTH ACCOUNT
      // NO OTP OR TWILIO REQUIRED

      const created = await db.auth.admin.createUser({
        email: libraryEmail(mobile),
        password,
        email_confirm: true,
        app_metadata: {
          role: 'pending',
        },
      });

      if (created.error || !created.data.user) {
        console.error(
          'Account creation failed:',
          created.error?.code
        );

        return reply({
          error: 'Unable to create account',
        }, 409);
      }

      const uid = created.data.user.id;

      // INSERT LIBRARY DETAILS

      const inserted = await db
        .from('libraries')
        .insert({
          name: name.trim(),
          owner_name: owner_name.trim(),
          city: city.trim(),
          phone: mobile,
          total_seats,
          monthly_charge,
          expiry_date,
          plan_status: 'inactive',
          password: null,
          auth_user_id: uid,
        })
        .select('id')
        .single();

      if (inserted.error || !inserted.data) {
        const cleanup =
          await db.auth.admin.deleteUser(uid);

        return reply({
          error: cleanup.error
            ? 'Registration failed; administrator reconciliation required'
            : 'Registration failed',
        }, 500);
      }

      const id = inserted.data.id;

      // LINK AUTH ACCOUNT WITH LIBRARY

      const linked =
        await db.auth.admin.updateUserById(uid, {
          app_metadata: {
            role: 'library',
            library_id: String(id),
          },
        });

      if (linked.error) {
        return reply({
          error: 'Account linking failed; inactive library requires administrator reconciliation',
        }, 500);
      }

      // ACTIVATE LIBRARY

      const activated = await db
        .from('libraries')
        .update({
          plan_status: 'active',
        })
        .eq('id', id)
        .select('id')
        .single();

      if (activated.error) {
        return reply({
          error: 'Activation failed; administrator reconciliation required',
        }, 500);
      }

      return reply({
        success: true,
        libraryId: id,
      }, 201);
    }

    // RESET LIBRARY PASSWORD

    if (body.action === 'reset_password') {
      if (
        typeof body.id !== 'string' ||
        !body.id ||
        body.id.length > 128
      ) {
        return reply({
          error: 'Invalid library ID',
        }, 400);
      }

      const library = await db
        .from('libraries')
        .select('id,phone,auth_user_id')
        .eq('id', body.id)
        .maybeSingle();

      if (library.error) {
        return reply({
          error: 'Unable to verify library',
        }, 500);
      }

      if (!library.data) {
        return reply({
          error: 'Library not found',
        }, 404);
      }

      const uid = library.data.auth_user_id;

      if (typeof uid !== 'string' || !uid) {
        return reply({
          error: 'Account migration required',
        }, 409);
      }

      const target =
        await db.auth.admin.getUserById(uid);

      const account = target.data?.user;

      if (
        target.error ||
        !account ||
        account.app_metadata.role !== 'library' ||
        account.app_metadata.library_id !==
          String(library.data.id)
      ) {
        return reply({
          error: 'Account mapping mismatch',
        }, 403);
      }

      const expectedEmail =
        libraryEmail(library.data.phone);

      const validEmail =
        account.email === expectedEmail;

      const validLegacyPhone =
        account.phone?.replace(/^\+/, '') ===
        '91' + library.data.phone;

      if (!validEmail && !validLegacyPhone) {
        return reply({
          error: 'Account mapping mismatch',
        }, 403);
      }

      // RESET PASSWORD AND MIGRATE OLD PHONE ACCOUNT

      const updated =
        await db.auth.admin.updateUserById(account.id, {
          email: expectedEmail,
          email_confirm: true,
          password: body.password,
        });

      if (updated.error) {
        console.error(
          'Password reset failed:',
          updated.error.code
        );

        return reply({
          error: 'Password reset failed',
        }, 500);
      }

      return reply({
        success: true,
      });
    }

    return reply({
      error: 'Invalid action',
    }, 400);

  } catch {
    return reply({
      error: 'Unable to process request',
    }, 500);
  }
}
