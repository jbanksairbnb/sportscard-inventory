-- "Recent values" for a Facebook auction lot.
--
-- The seller pastes the card's sold comps (from Card Ladder, 130point, eBay…)
-- once per lot. The public live-auctions page links to a picture drawn from
-- these comps plus the lot's LIVE high bid
-- (/seller/<handle>/auctions/values/<lot id>), so the picture stays current as
-- bids come in without being re-made.
--
-- sales is an array of { date, price, grade, graded, title, venue, url }
-- (see lib/lotValueReport.ts). The public route reads it with the service
-- role; there is no public select policy.

CREATE TABLE IF NOT EXISTS public.fb_lot_value_reports (
  lot_id        uuid PRIMARY KEY REFERENCES public.fb_auction_lots(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sales         jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_label  text,
  pulled_at     date,
  -- Extra chips shown under the title, e.g. "High Number, Pirates HOF".
  tags          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fb_lot_value_reports_sales_is_array CHECK (jsonb_typeof(sales) = 'array')
);

CREATE INDEX IF NOT EXISTS fb_lot_value_reports_user_idx ON public.fb_lot_value_reports(user_id);

ALTER TABLE public.fb_lot_value_reports ENABLE ROW LEVEL SECURITY;

-- The seller who owns the lot's auction manages its report.
DROP POLICY IF EXISTS fb_lot_value_reports_owner_select ON public.fb_lot_value_reports;
CREATE POLICY fb_lot_value_reports_owner_select ON public.fb_lot_value_reports
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS fb_lot_value_reports_owner_insert ON public.fb_lot_value_reports;
CREATE POLICY fb_lot_value_reports_owner_insert ON public.fb_lot_value_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.fb_auction_lots l
      JOIN public.fb_auctions a ON a.id = l.auction_id
      WHERE l.id = lot_id AND a.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS fb_lot_value_reports_owner_update ON public.fb_lot_value_reports;
CREATE POLICY fb_lot_value_reports_owner_update ON public.fb_lot_value_reports
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.fb_auction_lots l
      JOIN public.fb_auctions a ON a.id = l.auction_id
      WHERE l.id = lot_id AND a.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS fb_lot_value_reports_owner_delete ON public.fb_lot_value_reports;
CREATE POLICY fb_lot_value_reports_owner_delete ON public.fb_lot_value_reports
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());
