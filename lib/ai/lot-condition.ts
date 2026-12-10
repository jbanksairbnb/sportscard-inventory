import Anthropic from '@anthropic-ai/sdk';

// Quick photo check for a vintage card lot whose listing states no
// condition (app/api/cron/vintage-lots). The model looks at the listing's
// photos and says whether the cards shown look at or above the minimum
// condition. Anything short of a clear pass drops the lot: Jonathan only
// wants lots whose condition is known to be good.

export type LotPhotoVerdict = {
  verdict: 'pass' | 'fail' | 'unclear';
  typical_grade: string;      // e.g. "EX", "VG-EX"
  worst_flaws: string;        // short, specific
  notes: string;
  model: string;
};

const SYSTEM_PROMPT = `You check eBay listing photos of vintage baseball card LOTS (many cards, 1953-1980) for condition, for a collector who only wants lots in good shape.

Grade on the PSA scale using raw labels: Gem Mint, Mint, NM-MT, NM, EX-MT, EX, VG-EX, VG, G, P.

Decide a verdict against the minimum condition you are given:
- "pass": the cards you can see mostly look at or above the minimum. A few slightly weaker commons are fine. No visible creases, writing, tears, trimming, tape, stains or heavy rounding on more than an occasional card.
- "fail": a noticeable share of the visible cards are below the minimum, or you can see creases, writing, damage, or heavy wear.
- "unclear": the photos are too small, blurry, distant, stock images, or show too few cards to judge.

Be strict: when in doubt between pass and unclear, choose unclear. Never pass a lot on the strength of the title or seller's words; judge only what the photos show.

Report by calling the report_lot_condition tool exactly once. Do not answer in plain text.`;

const LABEL_FOR_PSA: Array<[number, string]> = [
  [9, 'Mint'], [8, 'NM-MT'], [7, 'NM'], [6, 'EX-MT'], [5, 'EX'], [4, 'VG-EX'], [3, 'VG'], [2, 'G'], [1, 'P'],
];

function labelForPsa(psa: number): string {
  for (const [p, l] of LABEL_FOR_PSA) if (psa >= p) return l;
  return 'P';
}

// eBay serves small thumbnails by default; ask for the 1600px rendition.
function largeEbayImage(url: string): string {
  return url.replace(/s-l\d+\.(jpg|jpeg|png|webp)/i, 's-l1600.$1');
}

export async function checkLotPhotos(args: {
  title: string;
  imageUrls: string[];
  minPsa: number;
}): Promise<LotPhotoVerdict> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not configured on the server.');
  const model = process.env.LOT_VISION_MODEL || 'claude-opus-5-5';
  const client = new Anthropic({ apiKey });

  const images = Array.from(new Set(args.imageUrls.map(largeEbayImage))).slice(0, 6);
  if (images.length === 0) {
    return { verdict: 'unclear', typical_grade: '', worst_flaws: '', notes: 'Listing has no photos.', model };
  }

  const content: Anthropic.ContentBlockParam[] = [
    ...images.map((url): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'url', url } })),
    {
      type: 'text',
      text: `Listing title: ${args.title}\nMinimum condition: ${labelForPsa(args.minPsa)} (PSA ${args.minPsa}).\nThese are the listing's photos. Judge the condition of the cards shown.`,
    },
  ];

  const response = await client.messages.create({
    model,
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    tools: [
      {
        name: 'report_lot_condition',
        description: 'Report the condition verdict for the card lot in the photos.',
        input_schema: {
          type: 'object',
          properties: {
            verdict: { type: 'string', enum: ['pass', 'fail', 'unclear'] },
            typical_grade: { type: 'string', description: 'Typical raw grade of the visible cards, e.g. "EX" or "VG-EX".' },
            worst_flaws: { type: 'string', description: 'The most serious flaws you can see, specific and short. Empty if none.' },
            notes: { type: 'string', description: 'One or two sentences on what the photos show and anything you could not judge.' },
          },
          required: ['verdict', 'typical_grade', 'worst_flaws', 'notes'],
        },
      },
    ],
    messages: [{ role: 'user', content }],
  });

  for (const block of response.content) {
    if (block.type === 'tool_use' && block.name === 'report_lot_condition') {
      const input = block.input as Partial<LotPhotoVerdict>;
      const verdict = input.verdict === 'pass' || input.verdict === 'fail' ? input.verdict : 'unclear';
      return {
        verdict,
        typical_grade: String(input.typical_grade || ''),
        worst_flaws: String(input.worst_flaws || ''),
        notes: String(input.notes || ''),
        model: response.model,
      };
    }
  }
  return { verdict: 'unclear', typical_grade: '', worst_flaws: '', notes: `No verdict returned (stop reason: ${response.stop_reason}).`, model: response.model };
}
