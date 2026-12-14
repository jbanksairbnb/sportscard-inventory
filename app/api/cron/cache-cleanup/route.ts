import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'

// Daily cleanup of expired eBay search results.
//
// /api/feed/ebay-hits caches each eBay search in ebay_search_cache for a few
// hours and never reads a row once it has expired, but nothing removed those
// rows, so the table kept growing (about 2,450 rows and 83 MB, nearly all of
// them expired, in December 2026). This deletes every expired row.
//
// Vercel Cron (vercel.json) calls this with `Authorization: Bearer
// $CRON_SECRET`; without CRON_SECRET set the route is closed.

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  )

  const { count, error } = await admin
    .from('ebay_search_cache')
    .delete({ count: 'exact' })
    .lt('expires_at', new Date().toISOString())

  if (error) {
    console.error('cache-cleanup: ebay_search_cache delete failed:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ ok: true, ebaySearchCacheDeleted: count ?? 0 })
}
