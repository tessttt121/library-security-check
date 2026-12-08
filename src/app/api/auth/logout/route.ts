
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-server';

export async function POST() {
  try {
    const supabase = await createClient();

    const { error } = await supabase.auth.signOut({
      scope: 'local',
    });

    if (error) {
      return NextResponse.json(
        { error: 'Logout failed' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { success: true },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );

  } catch {
    return NextResponse.json(
      { error: 'Unable to logout' },
      { status: 500 }
    );
  }
}
