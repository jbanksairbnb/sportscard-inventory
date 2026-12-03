import { createClient } from '@supabase/supabase-js'
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'

// Offers on a public set showcase (/seller/<handle>/set/<slug>).
//
//   POST  — anyone (no sign-in): submit an offer. The set must be public and
//           accepting offers. The set's minimum offer is the seller's secret:
//           an offer under it is saved as 'auto_declined' (so the seller can
//           still see it) and the buyer is told it was declined, never what
//           the minimum is.
//   GET   — set owner: ?slug=<slug> lists the offers on that set;
//           ?new=1 lists offers still marked 'new' across all their sets.
//   (Every offer also emails the seller when RESEND_API_KEY is set.)
//   PATCH — set owner: { id, status } marks an offer accepted / declined / new.

const MAX_OFFERS_PER_HOUR = 20

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
}

async function authed() {
  const cookieStore = await cookies()
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {}
        },
      },
    },
  )
}

const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const fmtMoney = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)

// Email the seller about an offer. Best effort: never fails the buyer's submit.
async function emailSeller(db: ReturnType<typeof admin>, sellerId: string, o: {
  slug: string; setTitle: string; amount: number; name: string; contact: string; message: string; autoDeclined: boolean; minOffer: number | null
}) {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) { console.warn('set-offers: RESEND_API_KEY not set, offer email skipped'); return }
  const { data: u } = await db.auth.admin.getUserById(sellerId)
  const to = u?.user?.email
  if (!to) return
  const site = 'https://sports-collective.com'
  const link = `${site}/set/${encodeURIComponent(o.slug)}/view`
  const title = o.setTitle || o.slug
  const subject = o.autoDeclined
    ? `Offer auto-declined: ${fmtMoney(o.amount)} on ${title}`
    : `New offer: ${fmtMoney(o.amount)} on ${title}`
  const note = o.autoDeclined
    ? `<p style="font-size:13px;color:#7a5f8a;">This was under your minimum offer${o.minOffer != null ? ` of ${fmtMoney(o.minOffer)}` : ''}, so the buyer was told it was declined and invited to send a higher offer. You can still contact them.</p>`
    : ''
  const html = `
    <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#3d1f4a;">
      <h2 style="margin:0 0 6px;">${o.autoDeclined ? 'Offer below your minimum' : 'You have a new offer'}</h2>
      <div style="font-size:14px;color:#7a5f8a;margin-bottom:16px;">${escapeHtml(title)}</div>
      <div style="font-size:30px;font-weight:700;color:#e36a2b;margin-bottom:16px;">${fmtMoney(o.amount)}</div>
      <table style="font-size:14px;line-height:1.6;border-collapse:collapse;">
        <tr><td style="padding:2px 14px 2px 0;color:#7a5f8a;">From</td><td>${escapeHtml(o.name)}</td></tr>
        <tr><td style="padding:2px 14px 2px 0;color:#7a5f8a;">Contact</td><td>${escapeHtml(o.contact)}</td></tr>
        ${o.message ? `<tr><td style="padding:2px 14px 2px 0;color:#7a5f8a;vertical-align:top;">Message</td><td style="white-space:pre-wrap;">${escapeHtml(o.message)}</td></tr>` : ''}
      </table>
      ${note}
      <p style="margin-top:20px;"><a href="${link}" style="background:#3d1f4a;color:#f8ecd0;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:700;">See all offers on this set</a></p>
    </div>`
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Sports Collective <noreply@sports-collective.com>', to, subject, html }),
    })
    if (!res.ok) console.error('set-offers: offer email failed', res.status, await res.text().catch(() => ''))
  } catch (e) {
    console.error('set-offers: offer email failed', e)
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  // Honeypot: a hidden field real visitors never fill in.
  if (clip(body.website, 200)) return NextResponse.json({ ok: true })

  const handle = clip(body.handle, 100)
  const slug = clip(body.slug, 200)
  const name = clip(body.name, 120)
  const contact = clip(body.contact, 200)
  const message = clip(body.message, 2000)
  const amount = Math.round(Number(body.amount) * 100) / 100

  if (!handle || !slug) return NextResponse.json({ error: 'Missing set' }, { status: 400 })
  if (!name) return NextResponse.json({ error: 'Please enter your name.' }, { status: 400 })
  if (!contact) return NextResponse.json({ error: 'Please enter an email, phone number or Facebook name so the seller can reach you.' }, { status: 400 })
  if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'Please enter an offer amount.' }, { status: 400 })

  const db = admin()
  const { data: seller } = await db.from('user_profiles').select('user_id').eq('handle', handle).maybeSingle()
  if (!seller) return NextResponse.json({ error: 'Set not found' }, { status: 404 })

  const { data: set } = await db
    .from('sets')
    .select('title, public_enabled, accept_offers, min_offer')
    .eq('user_id', seller.user_id)
    .eq('slug', slug)
    .maybeSingle()
  if (!set || !set.public_enabled) return NextResponse.json({ error: 'Set not found' }, { status: 404 })
  if (!set.accept_offers) return NextResponse.json({ error: 'This set is not taking offers right now.' }, { status: 400 })
  // Light flood protection per set.
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count } = await db
    .from('set_offers')
    .select('id', { count: 'exact', head: true })
    .eq('owner_user_id', seller.user_id)
    .eq('set_slug', slug)
    .gte('created_at', since)
  if ((count ?? 0) >= MAX_OFFERS_PER_HOUR) {
    return NextResponse.json({ error: 'Too many offers on this set right now. Please try again later.' }, { status: 429 })
  }

  const min = set.min_offer != null ? Number(set.min_offer) : null
  const autoDeclined = min != null && amount < min

  const { error } = await db.from('set_offers').insert({
    owner_user_id: seller.user_id,
    set_slug: slug,
    set_title: set.title,
    amount,
    buyer_name: name,
    buyer_contact: contact,
    message: message || null,
    status: autoDeclined ? 'auto_declined' : 'new',
  })
  if (error) return NextResponse.json({ error: 'Could not send your offer. Please try again.' }, { status: 500 })

  await emailSeller(db, seller.user_id, {
    slug, setTitle: set.title || '', amount, name, contact, message, autoDeclined, minOffer: min,
  })

  if (autoDeclined) {
    return NextResponse.json({
      declined: true,
      error: "Sorry, the seller can't accept an offer at that amount. You're welcome to send a higher offer.",
    }, { status: 422 })
  }

  // Best effort: surface it in the owner's notifications too.
  await db.from('notifications').insert({
    user_id: seller.user_id,
    kind: 'set_offer',
    payload: { set_slug: slug, set_title: set.title, amount, buyer_name: name },
    link: `/set/${encodeURIComponent(slug)}/view`,
  }).then(() => undefined, () => undefined)

  return NextResponse.json({ ok: true })
}

export async function GET(req: NextRequest) {
  const supabase = await authed()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const params = new URL(req.url).searchParams
  // ?new=1 — every offer still marked 'new', across all the owner's sets
  // (the home page's "you have offers" alert).
  if (params.get('new') === '1') {
    const { data, error } = await supabase
      .from('set_offers')
      .select('id, set_slug, set_title, amount, buyer_name, created_at')
      .eq('owner_user_id', user.id)
      .eq('status', 'new')
      .order('created_at', { ascending: false })
      .limit(50)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ offers: data || [] })
  }
  const slug = params.get('slug')
  if (!slug) return NextResponse.json({ error: 'Missing slug' }, { status: 400 })
  const { data, error } = await supabase
    .from('set_offers')
    .select('id, amount, buyer_name, buyer_contact, message, status, created_at')
    .eq('owner_user_id', user.id)
    .eq('set_slug', slug)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ offers: data || [] })
}

export async function PATCH(req: NextRequest) {
  const supabase = await authed()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => ({})) as { id?: string; status?: string }
  if (!body.id || !['new', 'accepted', 'declined'].includes(String(body.status))) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const { error } = await supabase
    .from('set_offers')
    .update({ status: body.status })
    .eq('id', body.id)
    .eq('owner_user_id', user.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
