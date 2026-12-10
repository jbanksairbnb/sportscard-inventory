import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { getEbayAppToken } from '@/lib/ebayAppToken'
import { checkLotPhotos } from '@/lib/ai/lot-condition'
import {
  DEFAULT_MIN_PSA, buildQueries, ebayConditionDescriptorToPsa,
  parseLotTitle, pricePerCard, scoreLot, statedCondition,
} from '@/lib/vintageLots'

// Daily scan for baseball lots and partial sets from 1953-1980 on eBay.
//
// Vercel Cron (vercel.json) calls this with `Authorization: Bearer
// $CRON_SECRET`. It only uses eBay's public Browse API with the site's app
// keys: it reads listings and never touches anyone's eBay account, so it
// cannot bid, buy or watch.
//
// For each listing: parse the title (years, brand, card count, key cards),
// price it per card against the era limit, then check condition. Stated
// condition (title, then the listing's item specifics / description) must be
// at or above LOT_MIN_PSA (default 5 = EX). With nothing stated, an AI look
// at the photos must pass it. Deals land in vintage_lot_finds (shown on the
// Home page) and new ones are emailed as a list to vet.

export const runtime = 'nodejs'
export const maxDuration = 300

type Summary = {
  itemId: string
  title: string
  itemWebUrl: string
  price?: { value: string; currency: string }
  currentBidPrice?: { value: string; currency: string }
  image?: { imageUrl: string }
  buyingOptions?: string[]
  itemEndDate?: string
  seller?: { username: string }
  shippingOptions?: { shippingCost?: { value: string; currency: string }; shippingCostType?: string }[]
}

type ItemDetail = {
  image?: { imageUrl: string }
  additionalImages?: { imageUrl: string }[]
  conditionDescriptors?: { name: string; values?: { content: string }[] }[]
  localizedAspects?: { name: string; value: string }[]
  description?: string
  shortDescription?: string
}

type FindRow = {
  item_id: string
  status: string
  condition_pass: boolean | null
  condition_label: string | null
  condition_source: string | null
  condition_notes: string | null
  emailed_at: string | null
  found_at: string
}

const EBAY_HEADERS = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' })

async function search(token: string, q: string): Promise<Summary[]> {
  const url = new URL('https://api.ebay.com/buy/browse/v1/item_summary/search')
  url.searchParams.set('q', q)
  url.searchParams.set('limit', '200')
  url.searchParams.set('sort', 'newlyListed')
  url.searchParams.set('filter', 'buyingOptions:{FIXED_PRICE|AUCTION},priceCurrency:USD')
  url.searchParams.set('aspect_filter', 'categoryId:64482,Sport:{Baseball}')
  const res = await fetch(url.toString(), { headers: EBAY_HEADERS(token) })
  if (!res.ok) {
    console.error('vintage-lots search failed:', q, res.status, await res.text())
    return []
  }
  const data = await res.json() as { itemSummaries?: Summary[] }
  return data.itemSummaries || []
}

async function getItem(token: string, itemId: string): Promise<ItemDetail | null> {
  const res = await fetch(`https://api.ebay.com/buy/browse/v1/item/${encodeURIComponent(itemId)}`, { headers: EBAY_HEADERS(token) })
  if (!res.ok) {
    console.error('vintage-lots getItem failed:', itemId, res.status)
    return null
  }
  return await res.json() as ItemDetail
}

async function parallelMap<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return out
}

function money(v?: { value: string }): number {
  const n = v ? parseFloat(v.value) : NaN
  return Number.isFinite(n) ? n : NaN
}

// Damage words we trust in a seller's description. Narrower than the title
// list: descriptions are full of boilerplate ("fair price", "holes punched
// in the toploader").
const DESCRIPTION_DAMAGE = /\b(creased?|creases|creasing|writing on|pen marks?|trimmed|pin ?holes?|taped|water damage|torn)\b/i
const NEGATED = /\b(?:no|without|zero|free of|never)\s+(?:\w+\s+){0,2}?(?:crease[sd]?|creasing|writing|pen marks?|trimmed|pin ?holes?|tape[d]?|water damage|tears?|torn)\b/gi

function stripHtml(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&amp;|&#\d+;/g, ' ').replace(/\s+/g, ' ')
}

// What the listing itself says about condition, beyond the title.
function listingCondition(d: ItemDetail): { stated: { psa: number; label: string } | null; damage: string | null } {
  let stated: { psa: number; label: string } | null = null
  const consider = (s: { psa: number; label: string } | null) => { if (s && (!stated || s.psa < stated.psa)) stated = s }
  for (const cd of d.conditionDescriptors || []) {
    for (const v of cd.values || []) {
      if (/condition/i.test(cd.name)) consider(ebayConditionDescriptorToPsa(v.content))
      if (/grade/i.test(cd.name)) consider(statedCondition(`${cd.name} ${v.content}`))
    }
  }
  for (const a of d.localizedAspects || []) {
    if (/condition|grade/i.test(a.name)) consider(ebayConditionDescriptorToPsa(a.value) || statedCondition(a.value))
  }
  const desc = stripHtml(`${d.shortDescription || ''} ${d.description || ''}`).slice(0, 20000)
  consider(statedCondition(desc))
  const m = desc.replace(NEGATED, ' ').match(DESCRIPTION_DAMAGE)
  return { stated, damage: m ? m[1].toLowerCase() : null }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const started = Date.now()
  const minPsa = Number(process.env.LOT_MIN_PSA) || DEFAULT_MIN_PSA
  const maxPhotoChecks = Number(process.env.LOT_MAX_PHOTO_CHECKS) || 25

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
  const token = await getEbayAppToken()

  // 1. Search. Several queries overlap, so de-dupe by item id.
  const results = await parallelMap(buildQueries(), 4, q => search(token, q))
  const byId = new Map<string, Summary>()
  for (const list of results) for (const s of list) byId.set(s.itemId, s)

  // 2. Title + price checks (free, every run, so auction prices stay current).
  type Candidate = { s: Summary; parse: ReturnType<typeof parseLotTitle>; price: number; shipping: number; ppc: number; limit: number; score: number }
  const candidates: Candidate[] = []
  const rejected: Record<string, unknown>[] = []
  const now = new Date().toISOString()
  for (const s of byId.values()) {
    const parse = parseLotTitle(s.title)
    if (!parse.isLot || parse.rejectReason) continue
    const price = money(s.currentBidPrice) || money(s.price)
    if (!Number.isFinite(price)) continue
    const ship = s.shippingOptions?.[0]
    const shipping = ship?.shippingCostType === 'CALCULATED' ? 0 : (money(ship?.shippingCost) || 0)
    const p = pricePerCard(price, shipping, parse.cardCount!, parse.years)
    const score = scoreLot(p, parse.keyCards, s.title)
    if (p.ppc > p.limit) {
      rejected.push({ item_id: s.itemId, reason: 'price per card over limit' })
      continue
    }
    if (parse.stated && parse.stated.psa < minPsa) continue
    candidates.push({ s, parse, price, shipping, ppc: p.ppc, limit: p.limit, score })
  }

  // Listings judged before keep their condition verdict.
  const ids = candidates.map(c => c.s.itemId)
  const existing = new Map<string, FindRow>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await admin.from('vintage_lot_finds')
      .select('item_id, status, condition_pass, condition_label, condition_source, condition_notes, emailed_at, found_at')
      .in('item_id', ids.slice(i, i + 200))
    for (const r of (data || []) as FindRow[]) existing.set(r.item_id, r)
  }

  // Previously listed deals whose price rose past the limit drop off.
  const priceRose = rejected.map(r => r.item_id as string)
  for (let i = 0; i < priceRose.length; i += 200) {
    await admin.from('vintage_lot_finds')
      .update({ status: 'rejected', reject_reason: 'price per card rose over the limit', updated_at: now })
      .eq('status', 'deal').in('item_id', priceRose.slice(i, i + 200))
  }

  // 3. Condition. Title first, then the listing, then photos (best scores
  // first, capped per run to bound cost).
  candidates.sort((a, b) => b.score - a.score)
  let photoChecks = 0
  let photoErrors = 0
  const upserts: Record<string, unknown>[] = []

  await parallelMap(candidates, 3, async (c) => {
    const prior = existing.get(c.s.itemId)
    let pass: boolean | null = prior?.condition_pass ?? null
    let label = prior?.condition_label ?? null
    let source = prior?.condition_source ?? null
    let notes = prior?.condition_notes ?? null

    if (pass === null && c.parse.stated) {
      pass = c.parse.stated.psa >= minPsa
      label = c.parse.stated.label; source = 'title'; notes = null
    }
    if (pass === null) {
      const detail = await getItem(token, c.s.itemId)
      if (!detail) return
      const lc = listingCondition(detail)
      if (lc.damage) {
        pass = false; source = 'listing'; label = lc.stated?.label ?? null; notes = `Listing mentions "${lc.damage}"`
      } else if (lc.stated) {
        pass = lc.stated.psa >= minPsa; label = lc.stated.label; source = 'listing'; notes = null
      } else {
        if (photoChecks >= maxPhotoChecks) return // try again next run
        photoChecks++
        const imgs = [detail.image?.imageUrl, ...(detail.additionalImages || []).map(i => i.imageUrl)].filter((u): u is string => !!u)
        try {
          const v = await checkLotPhotos({ title: c.s.title, imageUrls: imgs, minPsa })
          pass = v.verdict === 'pass'
          label = v.typical_grade || null
          source = 'photos'
          notes = [v.verdict === 'pass' ? 'Photos look OK' : v.verdict === 'fail' ? 'Photos show condition below target' : 'Photos too unclear to judge', v.worst_flaws, v.notes].filter(Boolean).join('. ')
        } catch (e) {
          photoErrors++
          console.error('vintage-lots photo check failed:', c.s.itemId, e)
          return
        }
      }
    }

    upserts.push({
      item_id: c.s.itemId,
      title: c.s.title,
      item_url: c.s.itemWebUrl,
      image_url: c.s.image?.imageUrl ?? null,
      years: c.parse.years,
      brand: c.parse.brand,
      card_count: c.parse.cardCount,
      price: c.price,
      shipping: c.shipping,
      price_per_card: Math.round(c.ppc * 1000) / 1000,
      ppc_limit: c.limit,
      key_cards: c.parse.keyCards,
      condition_pass: pass,
      condition_label: label,
      condition_source: source,
      condition_notes: notes,
      buying_options: c.s.buyingOptions || [],
      end_date: c.s.itemEndDate ?? null,
      seller: c.s.seller?.username ?? null,
      score: c.score,
      status: pass ? 'deal' : 'rejected',
      reject_reason: pass ? null : 'condition',
      found_at: prior?.found_at ?? now,
      updated_at: now,
    })
  })

  for (let i = 0; i < upserts.length; i += 200) {
    const { error } = await admin.from('vintage_lot_finds').upsert(upserts.slice(i, i + 200), { onConflict: 'item_id' })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // 4. Email the new deals as a list to vet.
  let emailed = 0
  const apiKey = process.env.RESEND_API_KEY
  if (apiKey) {
    const { data: fresh } = await admin.from('vintage_lot_finds')
      .select('item_id, title, item_url, card_count, price, shipping, price_per_card, ppc_limit, key_cards, condition_label, condition_source, buying_options, end_date, score')
      .eq('status', 'deal').is('emailed_at', null)
      .order('score', { ascending: false }).limit(50)
    const live = (fresh || []).filter(r => !r.end_date || new Date(r.end_date).getTime() > Date.now())
    if (live.length > 0) {
      const rows = live.map(r => {
        const auction = (r.buying_options || []).includes('AUCTION')
        const ends = auction && r.end_date ? ` · auction ends ${new Date(r.end_date).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET` : ''
        const keys = (r.key_cards || []).length ? ` · names ${(r.key_cards as string[]).join(', ')}` : ''
        const cond = r.condition_label ? `${r.condition_label} (${r.condition_source === 'photos' ? 'from photos' : 'stated'})` : (r.condition_source === 'photos' ? 'passed photo check' : '')
        return `<li style="margin-bottom:10px"><a href="${escapeHtml(r.item_url)}">${escapeHtml(r.title)}</a><br>` +
          `$${Number(r.price).toFixed(2)} + $${Number(r.shipping).toFixed(2)} ship · ${r.card_count} cards · <b>$${Number(r.price_per_card).toFixed(2)}/card</b> (limit $${Number(r.ppc_limit).toFixed(2)})` +
          `${cond ? ` · ${escapeHtml(cond)}` : ''}${escapeHtml(keys)}${ends}</li>`
      }).join('')
      const html = `<p>${live.length} new vintage lot${live.length === 1 ? '' : 's'} to vet, best deals first. Nothing has been bid on, bought or watched.</p><ol>${rows}</ol><p>Also on your Home page under Vintage lots.</p>`
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Sports Collective <noreply@sports-collective.com>',
          to: process.env.LOT_ALERT_EMAIL || 'jbanks@sports-collective.com',
          subject: `${live.length} vintage lot${live.length === 1 ? '' : 's'} to vet`,
          html,
        }),
      })
      if (res.ok) {
        emailed = live.length
        await admin.from('vintage_lot_finds').update({ emailed_at: now }).in('item_id', live.map(r => r.item_id))
      } else {
        console.error('vintage-lots email failed:', res.status, await res.text())
      }
    }
  }

  return NextResponse.json({
    ok: true,
    listingsSeen: byId.size,
    passedTitleAndPrice: candidates.length,
    judged: upserts.length,
    deals: upserts.filter(u => u.status === 'deal').length,
    photoChecks,
    photoErrors,
    emailed,
    ms: Date.now() - started,
  })
}
