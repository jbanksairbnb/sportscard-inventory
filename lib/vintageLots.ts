// Pure parsing / scoring for the vintage lot & partial-set scan
// (app/api/cron/vintage-lots). No I/O here so it can be unit-tested.
//
// A listing is a "deal" when it is a baseball lot or partial set from
// 1953-1980, its price per card (price + shipping, divided by the card count
// in the title) is under the era limit, and its condition passes: stated in
// the title / listing at or above the minimum, or — when nothing is stated —
// an AI look at the photos passes it (done by the cron, not here).

export const MIN_YEAR = 1953
export const MAX_YEAR = 1980

// Price-per-card ceilings by the earliest year in the lot. Starting guesses
// agreed with Jonathan on 2026-12-10; tune here.
export function ppcLimitForYear(year: number): number {
  if (year < 1960) return 3.0
  if (year < 1970) return 1.0
  return 0.4
}

// Minimum condition, on the PSA-equivalent scale (5 = EX). Override with
// LOT_MIN_PSA.
export const DEFAULT_MIN_PSA = 5

export type LotParse = {
  isLot: boolean
  rejectReason: string | null
  years: number[]
  brand: string | null
  cardCount: number | null
  keyCards: string[]
  stated: { psa: number; label: string } | null
  damaged: string | null
}

// ---------------------------------------------------------------- years

// Every year the title mentions, as 4-digit years. Decades ("1960s") map to
// their first in-range year. 2-digit forms like '68 count too.
export function extractYears(title: string): { years: number[]; outOfRange: boolean } {
  const years: number[] = []
  let outOfRange = false
  const t = title.replace(/[’‘]/g, "'")
  for (const m of t.matchAll(/\b(19\d\d|20\d\d)('?s)?(?=\b|')/g)) {
    const y = parseInt(m[1], 10)
    const isDecade = !!m[2]
    if (isDecade) {
      if (y === 1950) { years.push(MIN_YEAR); continue }
      if (y >= 1960 && y <= 1970 && y % 10 === 0) { years.push(y); continue }
      outOfRange = true
      continue
    }
    if (y < MIN_YEAR || y > MAX_YEAR) outOfRange = true
    else years.push(y)
  }
  for (const m of t.matchAll(/(?:^|[\s(])'(5[3-9]|[67]\d|80)\b/g)) {
    years.push(1900 + parseInt(m[1], 10))
  }
  return { years: Array.from(new Set(years)).sort((a, b) => a - b), outOfRange }
}

// ---------------------------------------------------------------- brand

export function detectBrand(title: string): string | null {
  const t = title.toLowerCase()
  if (/\btopps\b/.test(t)) return 'Topps'
  if (/\bbowman\b/.test(t)) return 'Bowman'
  if (/\b(o-?pee-?chee|opc)\b/.test(t)) return 'O-Pee-Chee'
  return null
}

// ---------------------------------------------------------------- lot / count

const LOT_WORDS = /\b(lot|lots|partial|starter set|near (?:complete|set)|nearly complete|almost complete|complete set|set break|collection|bulk|group of|\d+\s*\/\s*\d+)\b/i

const EXCLUDE: Array<[RegExp, string]> = [
  [/\b(reprints?|rp|custom|facsimile|novelty|replica)\b/i, 'reprint or custom'],
  [/\b(you|u) pick\b|\bpick (?:your|from|any)\b|\bchoose\b|\bcomplete your set\b|\bfinish your set\b|\bsingles? lot\b|\byour choice\b/i, 'pick-your-card listing'],
  [/\b(wax|cello|rack|vending)\s*(?:packs?|box(?:es)?)\b|\bunopened\b|\bsealed\b|\bwrappers?\b|\bempty box\b/i, 'packs or boxes'],
  [/\b(football|basketball|hockey|nfl|nba|nhl|soccer|non-sports?|star wars|garbage pail)\b/i, 'not baseball'],
]

// Card count from the title. Returns null when there is none we trust.
export function extractCardCount(title: string): number | null {
  const t = title.replace(/,(?=\d{3}\b)/g, '')
  const plausible = (n: number) => n >= 5 && n <= 2000 && !(n >= 1900 && n <= 2030)

  // "450/660" (partial sets)
  const frac = t.match(/\b(\d{2,4})\s*\/\s*(\d{3,4})\b/)
  if (frac) {
    const have = parseInt(frac[1], 10), of = parseInt(frac[2], 10)
    if (have <= of && plausible(have)) return have
  }
  const patterns = [
    /\blot of\s*\(?\s*(\d{1,4})(?!\d)\s*\)?(?!\s*(?:topps|bowman|o-?pee))/i,
    /\(\s*(\d{1,4})(?!\d)\s*\)\s*(?:different\s+|diff\.?\s+|total\s+|vintage\s+|baseball\s+)*(?:cards?|ct|pcs?)\b/i,
    /\b(\d{1,4})(?!\d)\s*(?:different\s+|diff\.?\s+|total\s+|vintage\s+|baseball\s+|topps\s+)*(?:cards?|ct|pcs?)\b/i,
    /\b(\d{1,4})(?!\d)\s*-\s*card\b/i,
    /\bx\s?(\d{2,4})(?!\d)/i,
    /\(\s*(\d{1,4})(?!\d)\s*\)/i,
  ]
  for (const re of patterns) {
    for (const m of t.matchAll(new RegExp(re.source, 'gi'))) {
      const n = parseInt(m[1], 10)
      if (plausible(n)) return n
    }
  }
  return null
}

// ---------------------------------------------------------------- key cards

// Hall of Famers and big names from the 1953-1980 era. Matched as whole
// phrases in the title; a lot that names them gets a score bump.
const KEY_CARDS: Array<[string, RegExp]> = [
  ['Mantle', /\bmantle\b/i], ['Mays', /\bmays\b/i], ['Aaron', /\baaron\b/i],
  ['Clemente', /\bclemente\b/i], ['Koufax', /\bkoufax\b/i], ['Ted Williams', /\bted williams\b/i],
  ['Jackie Robinson', /\bjackie robinson\b/i], ['Musial', /\bmusial\b/i], ['Berra', /\bberra\b/i],
  ['Maris', /\bmaris\b/i], ['Kaline', /\bkaline\b/i], ['Banks', /\bernie banks\b/i],
  ['Gibson', /\b(?:bob )?gibson\b/i], ['Seaver', /\bseaver\b/i], ['Ryan', /\bnolan ryan\b|\bryan\b/i],
  ['Rose', /\bpete rose\b/i], ['Bench', /\bbench\b/i], ['Yastrzemski', /\byastrzemski\b|\byaz\b/i],
  ['Reggie Jackson', /\breggie\b/i], ['Carew', /\bcarew\b/i], ['Killebrew', /\bkillebrew\b/i],
  ['Brock', /\bbrock\b/i], ['Carlton', /\bcarlton\b/i], ['Schmidt', /\bschmidt\b/i],
  ['Brett', /\bbrett\b/i], ['Yount', /\byount\b/i], ['Molitor', /\bmolitor\b/i],
  ['Ozzie Smith', /\bozzie\b/i], ['Rickey Henderson', /\brickey\b/i], ['Eddie Murray', /\beddie murray\b/i],
  ['Frank Robinson', /\bfrank robinson\b/i], ['Brooks Robinson', /\bbrooks robinson\b/i],
  ['Drysdale', /\bdrysdale\b/i], ['Marichal', /\bmarichal\b/i], ['McCovey', /\bmccovey\b/i],
  ['Stargell', /\bstargell\b/i], ['Palmer', /\bjim palmer\b/i], ['Spahn', /\bspahn\b/i],
  ['Whitey Ford', /\bwhitey ford\b/i], ['Mathews', /\beddie mathews\b/i], ['Santo', /\bsanto\b/i],
  ['Fisk', /\bfisk\b/i], ['Winfield', /\bwinfield\b/i], ['Eckersley', /\beckersley\b/i],
  ['Dawson', /\bandre dawson\b/i], ['Fergie Jenkins', /\bfergie\b|\bjenkins\b/i],
  ['Catfish Hunter', /\bcatfish\b/i], ['Rollie Fingers', /\bfingers\b/i], ['Munson', /\bmunson\b/i],
  ['Morgan', /\bjoe morgan\b/i], ['Perez', /\btony perez\b/i], ['Sutton', /\bdon sutton\b/i],
  ['Niekro', /\bniekro\b/i], ['Perry', /\bgaylord perry\b/i], ['Aparicio', /\baparicio\b/i],
]

export function extractKeyCards(title: string): string[] {
  const found: string[] = []
  for (const [name, re] of KEY_CARDS) if (re.test(title)) found.push(name)
  return found
}

// ---------------------------------------------------------------- condition

// Longest forms first: alternation is left-to-right, so "EX-MT" must win
// over "EX" and "VG-EX" over "VG".
const CONDITION_TOKENS: Array<[RegExp, number, string]> = [
  [/\bgem\s*-?\s*mint\b/i, 10, 'Gem Mint'],
  [/\bex\s*[-/]?\s*(?:mt|mint|nm)\b|\bexmt\b|\bexnm\b/i, 6, 'EX-MT'],
  [/\b(?:nm|near\s*mint)\s*[-/]\s*(?:mt|mint)\b|\bnmmt\b/i, 8, 'NM-MT'],
  [/\bnm\+/i, 7.5, 'NM+'],
  [/\bnear\s*mint\b|\bnr\.?\s*-?\s*(?:mint|mt)\b|\bnrmt\b|\bnm\b/i, 7, 'NM'],
  [/\bex\+/i, 5.5, 'EX+'],
  [/\bvg\s*[-/]\s*ex\b|\bvgex\b|\bvery good\s*[-/]\s*excellent\b/i, 4, 'VG-EX'],
  [/\bex\b|\bexcellent\b/i, 5, 'EX'],
  [/\bvg\+/i, 3.5, 'VG+'],
  [/\bvg\b|\bvery good\b/i, 3, 'VG'],
  [/\bg\s*[-/]\s*vg\b|\bgvg\b/i, 2.5, 'G-VG'],
  [/\bpoor\b|\bpr\b/i, 1, 'P'],
]

// Lowest condition the text states (a lot "VG-EX to EX-MT" is judged VG-EX).
// Each match is blanked out after it's read so "EX-MT" isn't read again as
// "EX".
export function statedCondition(text: string): { psa: number; label: string } | null {
  let t = ` ${text} `
  let worst: { psa: number; label: string } | null = null
  const graded = t.match(/\b(PSA|SGC|BGS|BVG|CGC)\s*[:#]?\s*(\d+(?:\.\d)?)\b/i)
  if (graded) {
    const g = parseFloat(graded[2])
    if (g >= 1 && g <= 10) worst = { psa: g, label: `${graded[1].toUpperCase()} ${graded[2]}` }
    t = t.replace(graded[0], ' ')
  }
  for (const [re, psa, label] of CONDITION_TOKENS) {
    const g = new RegExp(re.source, 'gi')
    if (g.test(t)) {
      if (!worst || psa < worst.psa) worst = { psa, label }
      t = t.replace(g, ' ')
    }
  }
  return worst
}

// eBay's "Card Condition" item specific on ungraded cards.
export function ebayConditionDescriptorToPsa(value: string): { psa: number; label: string } | null {
  const v = value.toLowerCase()
  if (v.includes('near mint')) return { psa: 7, label: 'NM (eBay: Near mint or better)' }
  if (v.includes('excellent')) return { psa: 5, label: 'EX (eBay: Excellent)' }
  if (v.includes('very good')) return { psa: 3, label: 'VG (eBay: Very good)' }
  if (v.includes('poor')) return { psa: 1, label: 'P (eBay: Poor)' }
  return null
}

const DAMAGE = /\b(crease[sd]?|creasing|writing|written on|pen marks?|marker|trimmed|taped?|glued|pin ?holes?|holes?|torn|tears?|water damage|stain(?:ed|s)?|fair|damaged|beat ?up|well[- ]loved|heavy wear|low[- ]grade|off[- ]condition|filler|rough|miscut|poor|pr)\b/i
const NEGATED_DAMAGE = /\b(?:no|without|zero|free of|minimal|never)\s+(?:\w+\s+){0,2}?(?:crease[sd]?|creasing|writing|pen marks?|marker|trimmed|tape|pin ?holes?|holes?|tears?|stains?|damage)\b/gi

export function damageWord(text: string): string | null {
  const m = text.replace(NEGATED_DAMAGE, ' ').match(DAMAGE)
  return m ? m[1].toLowerCase() : null
}

// ---------------------------------------------------------------- parse

export function parseLotTitle(title: string): LotParse {
  const { years, outOfRange } = extractYears(title)
  const base: LotParse = {
    isLot: false, rejectReason: null, years, brand: detectBrand(title),
    cardCount: extractCardCount(title), keyCards: extractKeyCards(title),
    stated: statedCondition(title), damaged: damageWord(title),
  }
  for (const [re, reason] of EXCLUDE) {
    if (re.test(title)) return { ...base, rejectReason: reason }
  }
  if (years.length === 0) return { ...base, rejectReason: outOfRange ? 'outside 1953-1980' : 'no year in title' }
  if (outOfRange) return { ...base, rejectReason: 'outside 1953-1980' }
  if (base.brand === null && /\b(fleer|donruss|kellogg|hostess|leaf|post|jello|upper deck|score)\b/i.test(title)) {
    return { ...base, rejectReason: 'not Topps, Bowman or O-Pee-Chee' }
  }
  if (!LOT_WORDS.test(title) && base.cardCount === null) return { ...base, rejectReason: 'not a lot or partial set' }
  if (base.cardCount === null) return { ...base, isLot: true, rejectReason: 'no card count in title' }
  if (base.damaged) return { ...base, isLot: true, rejectReason: `title mentions "${base.damaged}"` }
  return { ...base, isLot: true }
}

// ---------------------------------------------------------------- price / score

export type Pricing = { total: number; ppc: number; limit: number }

export function pricePerCard(price: number, shipping: number, cardCount: number, years: number[]): Pricing {
  const total = price + (Number.isFinite(shipping) ? shipping : 0)
  const ppc = total / cardCount
  return { total, ppc, limit: ppcLimitForYear(Math.min(...years)) }
}

// Higher is better. 1.0 means exactly at the era limit, 2.0 means half
// the limit, plus a bump for named key cards and partial sets.
export function scoreLot(p: Pricing, keyCards: string[], title: string): number {
  let s = p.limit / Math.max(p.ppc, 0.01)
  s += Math.min(keyCards.length, 4) * 0.5
  if (/\bpartial\b|\bnear(?:ly)? (?:complete|set)\b|\b\d{2,4}\s*\/\s*\d{3,4}\b/i.test(title)) s += 0.5
  return Math.round(s * 100) / 100
}

// Search queries: one per Topps year, plus Bowman and O-Pee-Chee. eBay
// keyword syntax: "(a,b)" is OR.
export function buildQueries(): string[] {
  const qs: string[] = []
  for (let y = MIN_YEAR; y <= MAX_YEAR; y++) qs.push(`${y} topps (lot,partial,cards)`)
  qs.push('1953 bowman (lot,partial,cards)', '1954 bowman (lot,partial,cards)', '1955 bowman (lot,partial,cards)')
  qs.push('o-pee-chee baseball (lot,partial,cards)')
  return qs
}
