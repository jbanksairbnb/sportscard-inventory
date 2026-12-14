// Title-level checks that keep the eBay Hits feed from matching the wrong
// card. The feed searches by year + brand + player, so without these a
// listing for a different card of the same player (#315 Earl Battey vs the
// wanted #582), a reprint, an off-center qualified slab, or a card from a
// different product (Embossed, Mini, Giants...) can slip through.

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Card numbers the title states explicitly, e.g. "#582", "# 582", "No. 582",
// "Card No:497". Years are never picked up because they need a marker.
export function statedCardNumbers(title: string): string[] {
  const out: string[] = []
  const re = /(?:#|\bno\.?|\bcard\s*no\.?:?)\s*(\d+[a-z]?)\b/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(title)) !== null) out.push(m[1].toLowerCase())
  return out
}

// True when the title can be this card number. If the title states card
// numbers with a marker (#, No.), one of them must be ours. Otherwise the
// bare number must appear as its own token outside the year.
export function titleMatchesCardNumber(title: string, cardNumber: string): boolean {
  const num = cardNumber.trim().toLowerCase()
  if (!num) return true
  const stated = statedCardNumbers(title)
  if (stated.length > 0) return stated.includes(num)
  const withoutYears = title.replace(/\b(18|19|20)\d\d\b/g, ' ')
  return new RegExp(`(^|[^0-9a-z])${escapeRegex(num)}([^0-9a-z]|$)`, 'i').test(withoutYears)
}

const REPRINT_REGEX = /\b(re-?prints?|rp|reproductions?|replicas?|custom|novelty|fake|counterfeit|facsimile card)\b/i

export function isReprint(title: string): boolean {
  return REPRINT_REGEX.test(title)
}

// PSA/SGC qualifiers (off-center, miscut, print defect, marks, stain,
// out of focus). A "PSA 8 (OC)" is a much weaker card than a PSA 8, and an
// "EX (OC)" raw card is not a clean EX.
const QUALIFIER_REGEX = /\(\s*(oc|mc|pd|mk|st|of)\s*\)|\b(oc|mc|pd|mk)\b|\b\d(?:\.\d)?\s*(oc|mc|pd|mk)\b|off[-\s]?cent(?:er|ered)/i

export function hasGradeQualifier(title: string): boolean {
  return QUALIFIER_REGEX.test(title)
}

// Product variants that share year/brand/player with the base set. When the
// listing names one the set doesn't (or the set is one the listing doesn't
// name), it's a different card.
const VARIANTS: { key: string; regex: RegExp }[] = [
  { key: 'mini', regex: /\bminis?\b/i },
  { key: 'embossed', regex: /\bembossed\b/i },
  { key: 'giants', regex: /\bgiants?\s*(set|card|#|\d)|\btopps giants\b/i },
  { key: 'deckle', regex: /\bdeckle\b/i },
  { key: 'stamp', regex: /\bstamps?\b/i },
  { key: 'rub-off', regex: /\brub[-\s]?offs?\b/i },
  { key: 'pin-up', regex: /\bpin[-\s]?ups?\b/i },
  { key: 'coin', regex: /\bcoins?\b/i },
  { key: 'super', regex: /\btopps super\b|\bsuper\s+(set|card|baseball)\b/i },
  { key: 'greatest moments', regex: /\bgreatest moments\b/i },
  { key: 'game', regex: /\btopps game\b|\bgame card\b/i },
  { key: 'o-pee-chee', regex: /\bo-?pee-?chee\b|\bopc\b/i },
  { key: 'venezuelan', regex: /\bvenezuelan?\b/i },
  { key: 'finest', regex: /\bfinest\b/i },
]

// For variant names that collide with team names ("Giants"), only treat the
// set side as a variant when the set title says so explicitly.
export function variantMismatch(title: string, setTitle: string, brand: string): string | null {
  const setText = `${setTitle} ${brand}`
  for (const v of VARIANTS) {
    const inListing = v.regex.test(title)
    const inSet = v.key === 'giants' ? /\btopps giants\b/i.test(setText) : v.regex.test(setText)
    if (v.key === 'giants' && !inSet) continue // "SF Giants" in a base-set title is fine
    if (inListing !== inSet) return v.key
  }
  return null
}

export type ListingRejection = 'card-number' | 'reprint' | 'qualifier' | 'variant' | null

export function rejectListing(
  title: string,
  want: { cardNumber: string; setTitle: string; brand: string },
): ListingRejection {
  if (!titleMatchesCardNumber(title, want.cardNumber)) return 'card-number'
  if (isReprint(title)) return 'reprint'
  if (hasGradeQualifier(title)) return 'qualifier'
  if (variantMismatch(title, want.setTitle, want.brand)) return 'variant'
  return null
}
