import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

// Vintage lot deals found by the daily scan (app/api/cron/vintage-lots),
// for the Home page list. Hides listings the user hid (shared with the eBay
// hits Hide button) and flags lots from a year + brand the user is building.

export async function GET() {
  const cookieStore = await cookies()
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {}
        },
      },
    }
  )
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )

  const since = new Date(Date.now() - 30 * 86400000).toISOString()
  const [findsRes, hiddenRes, setsRes] = await Promise.all([
    admin.from('vintage_lot_finds')
      .select('item_id, title, item_url, image_url, years, brand, card_count, price, shipping, price_per_card, ppc_limit, key_cards, condition_label, condition_source, condition_notes, buying_options, end_date, seller, score, found_at, updated_at')
      .eq('status', 'deal')
      .gte('updated_at', since)
      .order('score', { ascending: false })
      .limit(300),
    admin.from('ebay_hidden_items').select('item_id').eq('user_id', user.id),
    admin.from('sets').select('year, brand').eq('user_id', user.id),
  ])
  if (findsRes.error) {
    // Table not created yet (migration not run): show an empty list.
    return NextResponse.json({ lots: [], lastScan: null, warning: findsRes.error.message })
  }

  const hidden = new Set((hiddenRes.data || []).map(r => r.item_id as string))
  const building = new Set((setsRes.data || []).map(s => `${s.year}|${String(s.brand || '').toLowerCase()}`))
  const nowMs = Date.now()
  const lots = (findsRes.data || [])
    .filter(f => !hidden.has(f.item_id))
    .filter(f => !f.end_date || new Date(f.end_date).getTime() > nowMs)
    .map(f => {
      const brand = String(f.brand || '').toLowerCase()
      const buildingSet = brand !== '' && (f.years as number[]).some(y => building.has(`${y}|${brand}`))
      return { ...f, building_set: buildingSet, rank: Number(f.score) + (buildingSet ? 1 : 0) }
    })
    .sort((a, b) => b.rank - a.rank)

  const lastScan = (findsRes.data || []).reduce<string | null>((m, f) => (!m || f.updated_at > m ? f.updated_at : m), null)
  return NextResponse.json({ lots, lastScan })
}
