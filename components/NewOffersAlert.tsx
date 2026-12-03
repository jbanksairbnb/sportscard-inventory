'use client';

// Home-page alert for offers buyers sent from public set pages that the owner
// hasn't accepted or declined yet. Hidden when there are none.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { fmtMoney, fmtDate } from '@/lib/setShowcase';

type NewOffer = { id: string; set_slug: string; set_title: string | null; amount: number; buyer_name: string; created_at: string };

export default function NewOffersAlert() {
  const [offers, setOffers] = useState<NewOffer[]>([]);
  useEffect(() => {
    let live = true;
    fetch('/api/set-offers?new=1')
      .then(r => (r.ok ? r.json() : { offers: [] }))
      .then(j => { if (live) setOffers(Array.isArray(j.offers) ? j.offers : []); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  if (offers.length === 0) return null;
  return (
    <section className="panel-bordered" style={{ padding: '14px 18px', margin: '0 auto 20px', maxWidth: 1280, background: 'var(--paper)', borderColor: 'var(--orange)' }}>
      <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 8 }}>
        💬 You have {offers.length} new offer{offers.length === 1 ? '' : 's'}
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        {offers.slice(0, 6).map(o => (
          <Link key={o.id} href={`/set/${encodeURIComponent(o.set_slug)}/view`}
            style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap', textDecoration: 'none', color: 'var(--ink-soft)', fontSize: 13.5 }}>
            <span className="display" style={{ fontSize: 16, color: 'var(--orange)', minWidth: 96 }}>{fmtMoney(Number(o.amount))}</span>
            <span><strong style={{ color: 'var(--plum)' }}>{o.set_title || o.set_slug}</strong> from {o.buyer_name}</span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>{fmtDate(o.created_at)} · review →</span>
          </Link>
        ))}
        {offers.length > 6 && <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>+{offers.length - 6} more</span>}
      </div>
    </section>
  );
}
