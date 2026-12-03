import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { cardValueKey } from '@/lib/cardValueHistory'

// Public (no sign-in) comps behind one card's value on a set showcase page
// (/seller/<handle>/set/<slug>). Loaded on demand when a buyer clicks a price,
// so the page itself still ships no comps.
//
//   GET ?handle=&slug=&key=&card=
//     key  — the card's value-history identity key (cardValueKey)
//     card — its card number, to narrow the lookup
//
// Privacy: only the sold-sale facts leave here (date, price, sale type, grade,
// weight, listing link). Never the owner's notes, sessions or other columns.

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
}

type SnapshotRow = {
  source?: string | null
  source_label?: string | null
  grade_company?: string | null
  grade_value?: string | null
  sale_date?: string | null
  price?: number | null
  weight_pct?: number | null
  url?: string | null
}

const SOURCE_LABEL: Record<string, string> = {
  ebay_sold_auction: 'eBay auction',
  ebay_sold_bin: 'eBay Buy It Now',
  ebay_sold_best_offer: 'eBay best offer',
}

function safeUrl(u: unknown): string | null {
  const s = String(u ?? '').trim()
  return /^https:\/\//i.test(s) ? s.slice(0, 500) : null
}

export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams
  const handle = (sp.get('handle') || '').slice(0, 100)
  const slug = (sp.get('slug') || '').slice(0, 200)
  const key = (sp.get('key') || '').slice(0, 300)
  const card = (sp.get('card') || '').trim().slice(0, 40)
  if (!handle || !slug || !key || !card) return NextResponse.json({ error: 'Bad request' }, { status: 400 })

  const db = admin()
  const { data: seller } = await db.from('user_profiles').select('user_id').eq('handle', handle).maybeSingle()
  if (!seller) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Same visibility rule as the showcase page: public, or listed as a set.
  const { data: set } = await db.from('sets').select('public_enabled').eq('user_id', seller.user_id).eq('slug', slug).maybeSingle()
  if (!set) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!set.public_enabled) {
    const { data: listing } = await db.from('listings').select('id')
      .eq('user_id', seller.user_id).eq('listing_type', 'set').eq('set_slug', slug).eq('status', 'active').maybeSingle()
    if (!listing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const { data: hist, error } = await db
    .from('card_value_history')
    .select('card_year, card_brand, card_number, card_grade, card_grading_company, card_raw_grade, market_value, created_at, mark_kind, snapshot')
    .eq('user_id', seller.user_id)
    .eq('set_slug', slug)
    .ilike('card_number', card.replace(/[%_\\]/g, m => `\\${m}`))
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) return NextResponse.json({ error: 'Could not load comps' }, { status: 500 })

  const marks = (hist || []).filter(h => cardValueKey({
    year: h.card_year, brand: h.card_brand, card_number: h.card_number,
    grade: h.card_grade, grading_company: h.card_grading_company, raw_grade: h.card_raw_grade,
  }) === key)

  const latest = marks[0] || null
  const withComps = marks.find(m => Array.isArray(m.snapshot?.rows) && m.snapshot.rows.length > 0) || null
  const comps = withComps
    ? (withComps.snapshot.rows as SnapshotRow[])
        .map(r => ({
          sale_date: r.sale_date || null,
          price: r.price != null && Number.isFinite(Number(r.price)) ? Number(r.price) : null,
          sale_type: (r.source && SOURCE_LABEL[r.source]) || r.source_label || (r.source ? r.source.replace(/_/g, ' ') : null),
          grade: [r.grade_company, r.grade_value].filter(Boolean).join(' ') || null,
          weight_pct: r.weight_pct != null && Number.isFinite(Number(r.weight_pct)) ? Number(r.weight_pct) : null,
          url: safeUrl(r.url),
        }))
        .filter(r => r.price !== null)
    : []

  return NextResponse.json({
    latest: latest ? { value: Number(latest.market_value), at: latest.created_at, kind: latest.mark_kind } : null,
    analysis: withComps ? { value: Number(withComps.market_value), at: withComps.created_at, kind: withComps.mark_kind } : null,
    comps,
  })
}
