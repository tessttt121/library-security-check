
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-server';

function reply(body: object, status: number) {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const { kind, phone, username, password } = body;

    if (
      typeof password !== 'string' ||
      !password ||
      password.length > 256
    ) {
      return reply({ error: 'Invalid credentials' }, 400);
    }

    const supabase = await createClient();

    let credentials: {
      email: string;
      password: string;
    };

    if (kind === 'library') {
      if (
        typeof phone !== 'string' ||
        !/^[6-9]\d{9}$/.test(phone.trim())
      ) {
        return reply({ error: 'Invalid mobile number' }, 400);
      }

      const mobile = phone.trim();

      credentials = {
        email: `library-${mobile}@accounts.example.invalid`,
        password,
      };

    } else if (kind === 'admin') {
      const adminEmail = process.env.SUPER_ADMIN_EMAIL;

      if (
        username !== 'admin' ||
        !adminEmail
      ) {
        return reply({ error: 'Invalid credentials' }, 401);
      }

      credentials = {
        email: adminEmail,
        password,
      };

    } else {
      return reply({ error: 'Invalid login type' }, 400);
    }

    const { data, error } =
      await supabase.auth.signInWithPassword(credentials);

    if (error || !data.user) {
      console.error(
        'Authentication failed:',
        error?.code
      );

      return reply({ error: 'Invalid credentials' }, 401);
    }

    const metadata = data.user.app_metadata;
    const role = metadata.role;
    const libraryId = metadata.library_id;

    if (kind === 'admin' && role === 'admin') {
      return reply({
        success: true,
        role: 'admin',
      }, 200);
    }

    if (
      kind === 'library' &&
      role === 'library' &&
      typeof libraryId === 'string' &&
      libraryId.length > 0
    ) {
      return reply({
        success: true,
        role: 'library',
        libraryId,
      }, 200);
    }

    await supabase.auth.signOut({ scope: 'local' });

    return reply({
      error: 'Account access denied',
    }, 403);

  } catch {
    return reply({
      error: 'Unable to process login',
    }, 500);
  }
}
