'use client';

import NewOffersAlert from '@/components/NewOffersAlert';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { createClient } from '@/lib/supabase/client';
import { collectRowImageUrls, pruneCardImages } from '@/lib/image-cleanup';
import { uploadCardImageWithThumb } from '@/lib/upload-card-image';
import { applyOwnedTransition, ensureRowIds } from '@/lib/inventory';
import { RAW_GRADES as SHARED_RAW_GRADES } from '@/lib/listingTitle';
import SCLogo from '@/components/SCLogo';
import CartIcon from '@/components/CartIcon';
import EbayHitsFeed from '@/components/EbayHitsFeed';
import VintageLotsFeed from '@/components/VintageLotsFeed';
import { computeSetCompletion } from '@/lib/setSlots';

function SearchIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function BellIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function CameraIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

function TradeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <polyline points="17 1 21 5 17 9" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <polyline points="7 23 3 19 7 15" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  );
}

function PlusIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function PinIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}

function DiamondIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <rect x="4" y="4" width="16" height="16" transform="rotate(45 12 12)" />
    </svg>
  );
}


type SetRow = {
  slug: string;
  title: string;
  year: number;
  brand: string;
  row_count: number;
  owned_count: number;
  owned_pct: number;
  // total_cost / gain_loss / purpose came over with the set cards when the
  // separate "My Shelf" page was folded into Sets in Progress below.
  total_cost: number;
  total_value: number;
  gain_loss: number;
  updated_at: number;
  share_token: string | null;
  // Soft classification: 'personal' (collection), 'inventory' (building to
  // sell), 'for-sale' (currently a complete-set marketplace listing). Drives
  // the filter pills and the badge on each card.
  purpose?: 'personal' | 'inventory' | 'for-sale';
};

type PurposeFilter = 'all' | 'personal' | 'inventory' | 'for-sale';

const PURPOSE_LABELS: Record<Exclude<PurposeFilter, 'all'>, string> = {
  personal: 'Personal',
  inventory: 'Inventory',
  'for-sale': 'For Sale',
};
const PURPOSE_BADGE_BG: Record<Exclude<PurposeFilter, 'all'>, string> = {
  personal: 'var(--teal)',
  inventory: 'var(--mustard)',
  'for-sale': 'var(--orange)',
};
const PURPOSE_BADGE_FG: Record<Exclude<PurposeFilter, 'all'>, string> = {
  personal: 'var(--cream)',
  inventory: 'var(--plum)',
  'for-sale': 'var(--cream)',
};
const DONUT_COLORS = ['#e8742c', '#ecdbb8'];

const fmtCurrency = (n: number) =>
  `$${(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function LogoShowcase() {
  return (
    <section style={{ margin: '28px 0 0', padding: 0 }}>
      <div style={{
        position: 'relative', background: 'var(--cream)', border: '2px solid var(--plum)',
        borderRadius: 0, boxShadow: '0 4px 0 var(--plum)', padding: '24px 28px',
        display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 28, alignItems: 'center', overflow: 'hidden',
      }}>
        <svg viewBox="0 0 800 200" preserveAspectRatio="xMidYMid slice"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.25, pointerEvents: 'none' }}>
          <g transform="translate(400 100)">
            {Array.from({ length: 20 }).map((_, i) => {
              const a = (i / 20) * Math.PI * 2;
              return <polygon key={i} points="-18,0 18,0 0,-500"
                fill={i % 2 === 0 ? '#e5b53d' : '#e8742c'} transform={`rotate(${(a * 180) / Math.PI})`} />;
            })}
          </g>
        </svg>
        <div style={{ position: 'relative' }}><SCLogo size={150} /></div>
        <div style={{ position: 'relative' }}>
          <div className="eyebrow" style={{ marginBottom: 6, color: 'var(--orange)' }}>★ Introducing ★</div>
          <div className="wordmark" style={{ fontSize: 60, color: 'var(--orange)', lineHeight: 1, textShadow: '3px 3px 0 var(--mustard), 5px 5px 0 var(--plum)' }}>Sports</div>
          <div className="display" style={{ fontSize: 44, color: 'var(--plum)', letterSpacing: '0.04em', marginTop: -4 }}>COLLECTIVE</div>
          <p style={{ margin: '10px 0 0', fontSize: 13.5, color: 'var(--ink-soft)', maxWidth: 460, lineHeight: 1.5, fontWeight: 500 }}>
            A home for collectors. Manage your binders, chase want lists, and sell your extras.
          </p>
        </div>
        <div style={{ position: 'relative', display: 'flex', gap: 6, alignItems: 'center' }}>
          <span className="chip chip-rust">Collect</span>
          <span className="chip chip-gold">Trade</span>
          <Link href="/members" className="chip chip-forest" style={{ textDecoration: 'none', cursor: 'pointer' }}>Connect</Link>
        </div>
      </div>
    </section>
  );
}

function Hero({ userId, avatar, cover, profile, onAvatarChange, onCoverChange, onCoverPositionChange, onToggleShared }: {
  userId: string;
  avatar: string | null; cover: string | null;
  profile: CollectorProfile;
  onAvatarChange: (url: string) => void; onCoverChange: (url: string) => void;
  onCoverPositionChange: (x: number, y: number, zoom: number, fit: 'cover' | 'contain') => void;
  onToggleShared: () => void;
}) {
  const coverInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const coverContainerRef = useRef<HTMLDivElement>(null);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [adjustingCover, setAdjustingCover] = useState(false);
  const [posX, setPosX] = useState<number>(profile.cover_position_x);
  const [posY, setPosY] = useState<number>(profile.cover_position_y);
  const [zoom, setZoom] = useState<number>(profile.cover_zoom);
  const [fit, setFit] = useState<'cover' | 'contain'>(profile.cover_fit);
  const dragStartRef = useRef<{ x: number; y: number; startPosX: number; startPosY: number } | null>(null);

  // Clamp range for the zoom slider. 1.0 = fit (same as cover today).
  // Allow a little zoom-out (down to 0.7) for landscape banners that need
  // breathing room; cap zoom-in at 3× to avoid extreme pixelation.
  const ZOOM_MIN = 0.7;
  const ZOOM_MAX = 3.0;

  useEffect(() => {
    if (!adjustingCover) {
      setPosX(profile.cover_position_x);
      setPosY(profile.cover_position_y);
      setZoom(profile.cover_zoom);
      setFit(profile.cover_fit);
    }
  }, [profile.cover_position_x, profile.cover_position_y, profile.cover_zoom, profile.cover_fit, adjustingCover]);

  function startReposition() {
    setPosX(profile.cover_position_x);
    setPosY(profile.cover_position_y);
    setZoom(profile.cover_zoom);
    setFit(profile.cover_fit);
    setAdjustingCover(true);
  }

  async function saveCoverPosition() {
    onCoverPositionChange(posX, posY, zoom, fit);
    setAdjustingCover(false);
    if (userId) {
      const supabase = createClient();
      await supabase.from('user_profiles').upsert({
        user_id: userId,
        cover_position_x: posX,
        cover_position_y: posY,
        cover_zoom: zoom,
        cover_fit: fit,
      });
    }
  }

  function cancelReposition() {
    setPosX(profile.cover_position_x);
    setPosY(profile.cover_position_y);
    setZoom(profile.cover_zoom);
    setFit(profile.cover_fit);
    setAdjustingCover(false);
  }

  function bumpZoom(delta: number) {
    setZoom(z => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round((z + delta) * 100) / 100)));
  }

   function onCoverPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!adjustingCover) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY, startPosX: posX, startPosY: posY };
  }
  function onCoverPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!adjustingCover || !dragStartRef.current) return;
    const rect = coverContainerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    const deltaXPct = (dx / rect.width) * 100;
    const deltaYPct = (dy / rect.height) * 100;
    setPosX(Math.max(0, Math.min(100, dragStartRef.current.startPosX - deltaXPct)));
    setPosY(Math.max(0, Math.min(100, dragStartRef.current.startPosY - deltaYPct)));
  }
  function onCoverPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.releasePointerCapture(e.pointerId);
    dragStartRef.current = null;
  }

  async function handleUpload(
    e: React.ChangeEvent<HTMLInputElement>,
    storagePath: string,
    profileKey: 'avatar_url' | 'cover_url',
    cb: (url: string) => void,
    setUploading: (v: boolean) => void,
  ) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const supabase = createClient();
    const { error } = await uploadCardImageWithThumb(supabase, storagePath, file, { upsert: true });
    if (error) { alert('Upload failed: ' + error.message); setUploading(false); return; }
    const { data } = supabase.storage.from('card-images').getPublicUrl(storagePath);
    const url = data.publicUrl + `?t=${Date.now()}`;
    cb(url);
    await supabase.from('user_profiles').upsert({ user_id: userId, [profileKey]: url });
    setUploading(false);
    e.target.value = '';
  }

  const name = profile.display_name || 'YOUR NAME';
  const handle = profile.handle || 'handle';
  const city = profile.city || 'City';
  const team = profile.team || 'Your Team';
  const initials = name !== 'YOUR NAME'
    ? name.split(' ').map((s) => s[0]).slice(0, 2).join('')
    : 'YN';

  return (
    <section>
      <div ref={coverContainerRef} className="halftone cover-banner"
        onPointerDown={onCoverPointerDown}
        onPointerMove={onCoverPointerMove}
        onPointerUp={onCoverPointerUp}
        style={{
          position: 'relative',
          background: cover ? undefined : 'linear-gradient(135deg, #3d1f4a 0%, #2a1434 40%, #1f5a50 100%)',
          borderBottom: '3px solid var(--plum)', overflow: 'hidden',
          cursor: adjustingCover ? (dragStartRef.current ? 'grabbing' : 'grab') : 'default',
          touchAction: adjustingCover ? 'none' : 'auto',
        }}>
        {cover && (
          /* Cover renders as a positioned img so we can layer transform:scale
             on top of object-fit:cover. At zoom=1.0 this is visually
             identical to background-size:cover. transform-origin tracks the
             reposition point so zooming keeps that point in place. */
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={cover} alt=""
            style={{
              position: 'absolute', inset: 0,
              width: '100%', height: '100%',
              objectFit: fit,
              objectPosition: `${posX}% ${posY}%`,
              transform: `scale(${zoom})`,
              transformOrigin: `${posX}% ${posY}%`,
              userSelect: 'none', pointerEvents: 'none',
            }} />
        )}
        {!cover && (
          /* The default cover: a vintage banner built from five cards in the
             owner's own collection (1940 Play Ball Ted Williams, 1955 Bowman
             Ernie Banks, 1953 Topps Jackie Robinson, 1955 Topps Sandy Koufax,
             1954 Topps Hank Aaron), shot out of their slabs, straightened and
             laid on the site's sunburst-and-halftone backdrop.

             It's authored at 3200x720 with everything important inside the
             middle 80% and clear of the bottom 130px. The frame holds that
             same 40:9 ratio (.cover-banner), so across the normal range of
             window widths object-fit:cover just scales this image — the crop
             never changes. Only past the frame's min/max height clamps does
             cover start trimming, and then only the sides or the top and
             bottom margins the art leaves free — and the avatar and name
             block that overlap this box still don't land on a face. */
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src="/home-banner.jpg" alt=""
            style={{
              position: 'absolute', inset: 0, width: '100%', height: '100%',
              objectFit: 'cover', objectPosition: 'center',
              userSelect: 'none', pointerEvents: 'none',
            }} />
        )}
        <div style={{ position: 'absolute', top: 18, left: 22 }}>
          <span className="chip chip-gold"><DiamondIcon size={10} /> Charter Member · Est. 2023</span>
        </div>
        <div style={{ position: 'absolute', top: 18, right: 22, display: 'flex', gap: 8 }}>
          {adjustingCover ? (
            <>
              {/* Fit mode pill — Cover crops to fill, Contain shows the whole
                  image with letterbox. Lets sellers preserve full landscape
                  banners without auto-cropping on load. */}
              <div style={{
                display: 'flex', alignItems: 'center',
                padding: 3, borderRadius: 100,
                background: 'rgba(245,233,208,0.95)', border: '1.5px solid var(--plum)',
                gap: 2,
              }}>
                {(['cover', 'contain'] as const).map(m => (
                  <button key={m} type="button" onClick={() => setFit(m)}
                    title={m === 'cover' ? 'Crop to fill the banner' : 'Show the whole image (may letterbox)'}
                    style={{
                      padding: '3px 10px', borderRadius: 100, border: 'none',
                      background: fit === m ? 'var(--plum)' : 'transparent',
                      color: fit === m ? 'var(--cream)' : 'var(--plum)',
                      fontFamily: 'var(--font-mono)', fontSize: 10.5, fontWeight: 700,
                      letterSpacing: '0.04em', textTransform: 'uppercase', cursor: 'pointer',
                    }}>
                    {m === 'cover' ? 'Fill' : 'Whole image'}
                  </button>
                ))}
              </div>
              {/* Zoom controls live next to Save. Slider value 0.7–3.0 → multiplied
                  onto object-fit:cover via transform:scale on the img element.
                  Round-trip clamp matches bumpZoom() so +/- buttons and slider agree. */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '4px 10px', borderRadius: 100,
                background: 'rgba(245,233,208,0.95)', border: '1.5px solid var(--plum)',
              }}>
                <button type="button" onClick={() => bumpZoom(-0.1)}
                  title="Zoom out"
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 16, lineHeight: 1, color: 'var(--plum)', fontWeight: 700, padding: '0 4px' }}>−</button>
                <input type="range" min={ZOOM_MIN} max={ZOOM_MAX} step={0.05}
                  value={zoom}
                  onChange={e => setZoom(Number(e.target.value))}
                  style={{ width: 100, accentColor: 'var(--orange)' }} />
                <button type="button" onClick={() => bumpZoom(0.1)}
                  title="Zoom in"
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 16, lineHeight: 1, color: 'var(--plum)', fontWeight: 700, padding: '0 4px' }}>+</button>
                <span className="mono" style={{ fontSize: 10, color: 'var(--ink-mute)', fontWeight: 700, minWidth: 30 }}>
                  {Math.round(zoom * 100)}%
                </span>
              </div>
              <button className="btn btn-primary btn-sm" onClick={saveCoverPosition}
                style={{ background: 'var(--teal)', color: 'var(--cream)', borderColor: 'var(--teal)' }}>
                ✓ Save position
              </button>
              <button className="btn btn-ghost btn-sm" onClick={cancelReposition}
                style={{ background: 'rgba(245,233,208,0.95)' }}>
                Cancel
              </button>
            </>
          ) : (
            <>
              {cover && (
                <button className="btn btn-ghost btn-sm" onClick={startReposition}
                  style={{ background: 'rgba(245,233,208,0.95)' }}>
                  ↕ Reposition
                </button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={() => coverInputRef.current?.click()}
                disabled={uploadingCover}
                style={{ background: 'rgba(245,233,208,0.95)' }}>
                <CameraIcon size={13} /> {uploadingCover ? 'Uploading…' : 'Change cover'}
              </button>
              <input ref={coverInputRef} type="file" accept="image/*"
                onChange={(e) => handleUpload(e, `${userId}/cover`, 'cover_url', onCoverChange, setUploadingCover)}
                style={{ display: 'none' }} />
            </>
          )}
        </div>
        {adjustingCover && (
          <div style={{
            position: 'absolute', bottom: 18, left: '50%', transform: 'translateX(-50%)',
            background: 'rgba(42,20,52,0.85)', color: 'var(--cream)',
            padding: '8px 16px', borderRadius: 100, fontSize: 12, fontWeight: 600,
            letterSpacing: '0.05em', pointerEvents: 'none',
          }}>
            Drag the cover to reposition
          </div>
        )}
      </div>

      <div style={{
        maxWidth: 1280, margin: '0 auto', padding: '0 28px',
        display: 'flex', alignItems: 'flex-start', gap: 24, marginTop: -86, position: 'relative',
      }}>
        <div style={{ position: 'relative', width: 172, height: 172, flexShrink: 0 }}>
          <div className="avatar" data-shape="circle" style={{ width: 172, height: 172 }}>
            {avatar ? <img loading="lazy" decoding="async" src={avatar} alt={name} /> : (
              <div style={{
                width: '100%', height: '100%', display: 'grid', placeItems: 'center',
                background: 'linear-gradient(135deg, var(--plum) 0%, var(--plum-deep) 100%)',
                color: 'var(--mustard)', fontFamily: 'var(--font-display)', fontSize: 62,
              }}>{initials}</div>
            )}
          </div>
          <button onClick={() => avatarInputRef.current?.click()} title="Change profile picture" disabled={uploadingAvatar} style={{
            position: 'absolute', right: 4, bottom: 4, width: 38, height: 38, borderRadius: '50%',
            background: 'var(--orange)', color: 'var(--cream)', display: 'grid', placeItems: 'center',
            border: '2.5px solid var(--plum)', boxShadow: '0 2px 0 var(--plum)',
            opacity: uploadingAvatar ? 0.6 : 1,
          }}><CameraIcon size={16} /></button>
          <input ref={avatarInputRef} type="file" accept="image/*"
            onChange={(e) => handleUpload(e, `${userId}/avatar`, 'avatar_url', onAvatarChange, setUploadingAvatar)}
            style={{ display: 'none' }} />
        </div>

        <div style={{ flex: 1, paddingTop: 96 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <div className="eyebrow" style={{ marginBottom: 6, color: 'var(--orange)' }}>★ Collector · {city} ★</div>
              <h1 className="display" style={{ fontSize: 62, margin: 0, color: 'var(--plum)', lineHeight: 0.95 }}>{name}</h1>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 12, fontSize: 13, color: 'var(--ink-soft)', fontWeight: 500 }}>
                <span className="mono" style={{ fontWeight: 600 }}>@{handle}</span>
                <span style={{ color: 'var(--rule)' }}>●</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><PinIcon size={12} /> {city}</span>
                <span style={{ color: 'var(--rule)' }}>●</span>
                <span>Rooting for the <strong style={{ color: 'var(--plum)' }}>{team}</strong></span>
              </div>
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 10 }}>
              <button onClick={onToggleShared} className="btn btn-outline" title={profile.profile_shared ? 'Other members can find your profile from the Members page' : 'Your profile is hidden — only your Want list is visible'}>
                {profile.profile_shared ? '🔒 Make profile private' : '🔓 Make profile public'}
              </button>
              <button className="btn btn-primary"><PlusIcon size={13} /> Follow</button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

type StatItem = { label: string; value: string; sub: string; onClick?: () => void; link?: { label: string; href: string } };

function StatsStrip({ stats }: { stats: StatItem[] }) {
  return (
    <section style={{ maxWidth: 1280, margin: '0 auto', padding: '0 28px', marginBottom: 28 }}>
      <div className="panel-bordered" style={{ padding: '24px 28px', position: 'relative' }}>
        <div style={{
          position: 'absolute', top: -13, left: 24, background: 'var(--orange)', color: 'var(--cream)',
          padding: '3px 14px', border: '2px solid var(--plum)', borderRadius: 100,
          fontFamily: 'var(--font-body)', fontSize: 10.5, fontWeight: 700,
          letterSpacing: '0.18em', textTransform: 'uppercase', boxShadow: '0 2px 0 var(--plum)',
        }}>★ The Record ★</div>
        <div style={{ display: 'flex', alignItems: 'stretch' }}>
          {stats.flatMap((s, i) => [
            i > 0 ? <div key={`div-${i}`} style={{ width: 1, borderLeft: '2px dotted var(--plum)', margin: '0 24px', flexShrink: 0 }} /> : null,
            <div key={s.label} style={{ flex: 1, cursor: s.onClick ? 'pointer' : undefined }} onClick={s.onClick}>
              <div className="eyebrow" style={{ fontSize: 9.5, marginBottom: 6 }}>{s.label}</div>
              <div className="stat-num" style={{ fontSize: 38, color: s.onClick ? 'var(--orange)' : undefined }}>{s.value}</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--ink-mute)', marginTop: 3, fontWeight: 600 }}>{s.sub}</div>
              {s.link && (
                <Link href={s.link.href} onClick={e => e.stopPropagation()}
                  style={{ display: 'inline-block', marginTop: 4, fontFamily: 'var(--font-mono)', fontSize: 10.5, fontWeight: 700, color: 'var(--teal)', textDecoration: 'underline' }}>
                  {s.link.label}
                </Link>
              )}
            </div>,
          ])}
        </div>
      </div>
    </section>
  );
}

// ===== Consolidated Want List =====
// Aggregates every unowned card across all of the user's sets, grouped by
// year + brand so multiple sets of the same year/brand can be worked as one
// list. Targets resolve as row-override → set default_target (the set's
// default is never modified here). Edits write back to the specific source
// set's row; "✓ Bought" flips Owned on that one row. Each card carries its
// source set so the same card # living in two sets stays independently
// tracked and editable.

type TargetDefault = { type: string; low: string; high: string; companies: string };
type EditableSet = {
  slug: string;
  title: string;
  year: number;
  brand: string;
  rows: Array<Record<string, any>>;
  defaultTarget: TargetDefault;
};
type WantRowView = {
  slug: string;
  rowId: string;
  setTitle: string;
  cardNumber: string;
  player: string;
  row: Record<string, any>;
  def: TargetDefault;
};

const WL_TYPE_OPTIONS = ['', 'Raw', 'Graded'] as const;
const WL_NUMERIC_GRADES = Array.from({ length: 19 }, (_, i) => (10 - i * 0.5).toString().replace(/\.0$/, ''));

function wlGroupKey(year: number, brand: string) { return `${year}|${brand}`; }
// Value the row stores for a target field, or '' when it's inheriting the
// set default. The default is shown as the input placeholder, never written
// onto the row unless the user picks it.
function wlRowVal(row: Record<string, any>, key: string): string {
  if (key === 'Target Condition - Low') return String(row[key] ?? row['Target Condition'] ?? '').trim();
  return String(row[key] ?? '').trim();
}

function WantListModal({ onClose }: { onClose: () => void }) {
  const [sets, setSets] = useState<EditableSet[]>([]);
  const [userId, setUserId] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<Record<string, 'saving' | 'saved'>>({});
  // View-only selection: everything starts included; these hold what the
  // user has switched off. Never persisted — resets each time the modal opens.
  const [excludedSets, setExcludedSets] = useState<Set<string>>(() => new Set());
  const [excludedCards, setExcludedCards] = useState<Set<string>>(() => new Set());
  const setsRef = useRef<EditableSet[]>([]);
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => { setsRef.current = sets; }, [sets]);

  useEffect(() => {
    const supabase = createClient();
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setLoading(false); return; }
      setUserId(user.id);
      const { data: setsData } = await supabase
        .from('sets')
        .select('slug, title, year, brand, rows, default_target')
        .eq('user_id', user.id);
      if (!setsData) { setLoading(false); return; }
      const editable: EditableSet[] = setsData.map((s: any) => {
        const dt = (s.default_target || {}) as { type?: string; low?: string; high?: string; companies?: string };
        return {
          slug: s.slug,
          title: s.title || `${s.year || ''} ${s.brand || ''}`.trim(),
          year: Number(s.year) || 0,
          brand: String(s.brand || ''),
          // ensureRowIds so each want maps back to a stable row even when
          // the set's never been opened in the set editor before.
          rows: ensureRowIds((s.rows || []) as Array<Record<string, any>>),
          defaultTarget: {
            type: String(dt.type || ''), low: String(dt.low || ''),
            high: String(dt.high || ''), companies: String(dt.companies || ''),
          },
        };
      });
      setSets(editable);
      setLoading(false);
    }
    load();
    return () => { Object.values(saveTimers.current).forEach(clearTimeout); };
  }, []);

  async function persistSet(slug: string) {
    const s = setsRef.current.find(x => x.slug === slug);
    if (!s || !userId) return;
    const rows = s.rows;
    const { rowCount: total, ownedCount, ownedPct } = computeSetCompletion(rows);
    const toNum = (v: unknown) => { const n = Number(String(v ?? '').replace(/[$,]/g, '').trim()); return Number.isFinite(n) ? n : 0; };
    const totalCost = rows.reduce((a, r) => a + toNum(r['Cost']), 0);
    const totalValue = rows.reduce((a, r) => a + toNum(r['Value']), 0);
    const supabase = createClient();
    await supabase.from('sets').update({
      rows, row_count: total, owned_count: ownedCount, owned_pct: ownedPct,
      total_cost: totalCost, total_value: totalValue, gain_loss: totalValue - totalCost,
      updated_at: Date.now(),
    }).eq('user_id', userId).eq('slug', slug);
    setSaveState(prev => ({ ...prev, [slug]: 'saved' }));
  }

  function scheduleSave(slug: string) {
    setSaveState(prev => ({ ...prev, [slug]: 'saving' }));
    if (saveTimers.current[slug]) clearTimeout(saveTimers.current[slug]);
    saveTimers.current[slug] = setTimeout(() => persistSet(slug), 700);
  }

  function patchRow(slug: string, rowId: string, patch: Record<string, any>) {
    setSets(prev => prev.map(s => s.slug !== slug ? s : {
      ...s,
      rows: s.rows.map(r => String(r['_id']) === rowId ? { ...r, ...patch } : r),
    }));
    scheduleSave(slug);
  }

  function markBought(slug: string, rowId: string) {
    setSets(prev => prev.map(s => {
      if (s.slug !== slug) return s;
      const { nextRows } = applyOwnedTransition(s.rows, { rowIds: new Set([rowId]) }, true);
      return { ...s, rows: nextRows };
    }));
    scheduleSave(slug);
  }

  // Every unowned card matching the search, per set (before set exclusion).
  const matched = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out: Array<{ set: EditableSet; cards: WantRowView[] }> = [];
    for (const s of sets) {
      const cards: WantRowView[] = [];
      for (const row of s.rows) {
        if (String(row['Owned'] || '') === 'Yes') continue;
        const player = String(row['Player'] || row['Description'] || '');
        const cardNumber = String(row['Card #'] || '');
        if (!player && !cardNumber) continue;
        if (q) {
          const hay = `${s.year} ${s.brand} ${cardNumber} ${player}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        cards.push({ slug: s.slug, rowId: String(row['_id']), setTitle: s.title, cardNumber, player, row, def: s.defaultTarget });
      }
      if (cards.length) out.push({ set: s, cards });
    }
    out.sort((a, b) => (a.set.year - b.set.year) || a.set.brand.localeCompare(b.set.brand) || a.set.title.localeCompare(b.set.title));
    return out;
  }, [sets, search]);

  // Derive the grouped want list from the matched cards of included sets.
  const groups = useMemo(() => {
    const byGroup = new Map<string, { year: number; brand: string; cards: WantRowView[] }>();
    for (const { set: s, cards } of matched) {
      if (excludedSets.has(s.slug)) continue;
      const key = wlGroupKey(s.year, s.brand);
      let g = byGroup.get(key);
      if (!g) { g = { year: s.year, brand: s.brand, cards: [] }; byGroup.set(key, g); }
      g.cards.push(...cards);
    }
    const arr = Array.from(byGroup.values());
    arr.sort((a, b) => (a.year - b.year) || a.brand.localeCompare(b.brand));
    const cardNum = (c: WantRowView) => { const n = Number(c.cardNumber); return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY; };
    for (const g of arr) g.cards.sort((a, b) => (cardNum(a) - cardNum(b)) || a.player.localeCompare(b.player));
    return arr;
  }, [matched, excludedSets]);

  const cardKey = (c: WantRowView) => `${c.slug}:${c.rowId}`;
  const totalCards = groups.reduce((n, g) => n + g.cards.length, 0);
  const selectedCards = groups.reduce((n, g) => n + g.cards.filter(c => !excludedCards.has(cardKey(c))).length, 0);

  function toggleSet(slug: string) {
    setExcludedSets(prev => { const n = new Set(prev); if (n.has(slug)) n.delete(slug); else n.add(slug); return n; });
  }
  function setAllSets(include: boolean) {
    setExcludedSets(include ? new Set() : new Set(matched.map(m => m.set.slug)));
  }
  function toggleCard(c: WantRowView) {
    const k = cardKey(c);
    setExcludedCards(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  }
  // Partially or fully off → turn the whole group on; fully on → turn it off.
  function toggleGroup(cards: WantRowView[]) {
    const allOn = cards.every(c => !excludedCards.has(cardKey(c)));
    setExcludedCards(prev => {
      const n = new Set(prev);
      for (const c of cards) { if (allOn) n.add(cardKey(c)); else n.delete(cardKey(c)); }
      return n;
    });
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '60px 24px 24px', overflowY: 'auto',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--cream)', border: '3px solid var(--plum)',
          borderRadius: 16, boxShadow: '0 8px 0 var(--plum)',
          width: '100%', maxWidth: 1180, padding: 28,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 6 }}>
          <div className="display" style={{ fontSize: 26, color: 'var(--plum)', flex: 1 }}>Want List</div>
          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 700 }}>{selectedCards === totalCards ? `${totalCards} cards` : `${selectedCards} of ${totalCards} cards`}</span>
          <button type="button" className="btn btn-sm btn-outline" onClick={onClose}>✕ Close</button>
        </div>
        <p style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--ink-mute)' }}>
          Grouped by year + brand. Edits save to each card&apos;s own set; the set&apos;s default target is left untouched.
        </p>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 14px', border: '2px solid var(--plum)',
          borderRadius: 100, background: 'var(--cream)', marginBottom: 20,
        }}>
          <SearchIcon size={14} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by year, brand, card #, player…"
            autoFocus
            style={{
              border: 'none', outline: 'none', background: 'transparent',
              fontFamily: 'var(--font-body)', fontSize: 13, flex: 1, color: 'var(--plum)',
            }}
          />
        </div>
        {!loading && matched.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 20 }}>
            <span className="eyebrow" style={{ fontSize: 10, color: 'var(--ink-mute)' }}>Sets:</span>
            {matched.map(({ set: s, cards }) => {
              const on = !excludedSets.has(s.slug);
              return (
                <label key={s.slug} style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                  padding: '4px 10px', borderRadius: 100, fontSize: 12,
                  border: '1.5px solid var(--plum)', color: 'var(--plum)',
                  background: on ? 'var(--paper)' : 'transparent', opacity: on ? 1 : 0.55,
                }}>
                  <input type="checkbox" checked={on} onChange={() => toggleSet(s.slug)} />
                  {s.title} <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>({cards.length})</span>
                </label>
              );
            })}
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAllSets(true)}>All</button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAllSets(false)}>None</button>
          </div>
        )}
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40, color: 'var(--ink-mute)' }} className="eyebrow">Loading…</div>
        ) : totalCards === 0 ? (
          <div style={{ textAlign: 'center', padding: 40, color: 'var(--ink-mute)' }} className="eyebrow">No cards found</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
            {groups.map((g) => {
              const dirtySlugs = new Set(g.cards.map(c => c.slug));
              const anySaving = Array.from(dirtySlugs).some(sl => saveState[sl] === 'saving');
              const anySaved = !anySaving && Array.from(dirtySlugs).some(sl => saveState[sl] === 'saved');
              const groupSelected = g.cards.filter(c => !excludedCards.has(cardKey(c))).length;
              return (
              <div key={wlGroupKey(g.year, g.brand)}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 10 }}>
                  <input
                    type="checkbox"
                    title="Select / deselect every card in this group"
                    checked={groupSelected === g.cards.length}
                    ref={el => { if (el) el.indeterminate = groupSelected > 0 && groupSelected < g.cards.length; }}
                    onChange={() => toggleGroup(g.cards)}
                  />
                  <div className="display" style={{ fontSize: 18, color: 'var(--plum)' }}>{g.year || '—'} {g.brand || ''}</div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 700 }}>
                    {groupSelected === g.cards.length ? `${g.cards.length} needed` : `${groupSelected} of ${g.cards.length} selected`}
                  </span>
                  {anySaving && <span className="eyebrow" style={{ fontSize: 10, color: 'var(--orange)' }}>Saving…</span>}
                  {anySaved && <span className="eyebrow" style={{ fontSize: 10, color: 'var(--teal)' }}>✓ Saved</span>}
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ minWidth: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ background: 'var(--plum)' }}>
                        {['', 'Card #', 'Player', 'Set', 'Type', 'Cond. Low', 'Cond. High', 'Companies', 'Target $', 'Notes', ''].map((h, hi) => (
                          <th key={hi} style={{
                            padding: '9px 10px', textAlign: 'left',
                            fontFamily: 'var(--font-body)', fontSize: 9.5, fontWeight: 700,
                            letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--mustard)',
                            whiteSpace: 'nowrap',
                          }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {g.cards.map((c, i) => (
                        <WantRowEditor
                          key={`${c.slug}:${c.rowId}`}
                          card={c}
                          zebra={i % 2 === 0}
                          selected={!excludedCards.has(cardKey(c))}
                          onToggle={() => toggleCard(c)}
                          onPatch={(patch) => patchRow(c.slug, c.rowId, patch)}
                          onBought={() => markBought(c.slug, c.rowId)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function WantRowEditor({ card, zebra, selected, onToggle, onPatch, onBought }: {
  card: WantRowView;
  zebra: boolean;
  selected: boolean;
  onToggle: () => void;
  onPatch: (patch: Record<string, any>) => void;
  onBought: () => void;
}) {
  const { row, def } = card;
  const type = wlRowVal(row, 'Target Type') || def.type;
  const cellTd: React.CSSProperties = { padding: '6px 8px', borderTop: '1.5px solid var(--cream-warm)', verticalAlign: 'middle' };
  const inputStyle: React.CSSProperties = {
    width: '100%', minWidth: 70, padding: '4px 6px', fontSize: 12,
    border: '1.5px solid var(--rule)', borderRadius: 5, background: 'var(--cream)',
    color: 'var(--plum)', fontFamily: 'var(--font-body)',
  };
  // Low/High options track the resolved type: numeric for Graded, raw
  // labels for Raw, free-form text otherwise.
  const condOptions = type === 'Graded' ? WL_NUMERIC_GRADES : type === 'Raw' ? (SHARED_RAW_GRADES as readonly string[]) : null;

  function condCell(key: 'Target Condition - Low' | 'Target Condition - High') {
    const val = wlRowVal(row, key);
    const ph = key === 'Target Condition - Low' ? (def.low || '—') : (def.high || '—');
    if (condOptions) {
      return (
        <select style={inputStyle} value={val} onChange={e => onPatch({ [key]: e.target.value })}>
          <option value="">{ph === '—' ? 'Any' : `${ph} (default)`}</option>
          {condOptions.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    return <input style={inputStyle} value={val} placeholder={ph} onChange={e => onPatch({ [key]: e.target.value })} />;
  }

  return (
    <tr style={{ background: zebra ? 'var(--cream)' : 'var(--paper)', opacity: selected ? 1 : 0.4 }}>
      <td style={{ ...cellTd, width: 28 }}>
        <input type="checkbox" checked={selected} onChange={onToggle} title={selected ? 'Deselect this card' : 'Select this card'} />
      </td>
      <td className="mono" style={{ ...cellTd, fontSize: 12, fontWeight: 700, color: 'var(--plum)', whiteSpace: 'nowrap' }}>{card.cardNumber ? `#${card.cardNumber}` : '—'}</td>
      <td className="display" style={{ ...cellTd, fontSize: 13, color: 'var(--plum)' }}>{card.player || '—'}</td>
      <td className="eyebrow" style={{ ...cellTd, fontSize: 9.5, color: 'var(--orange)', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={card.setTitle}>{card.setTitle}</td>
      <td style={cellTd}>
        <select style={inputStyle} value={wlRowVal(row, 'Target Type')} onChange={e => onPatch({ 'Target Type': e.target.value })}>
          {WL_TYPE_OPTIONS.map(o => <option key={o} value={o}>{o === '' ? (def.type ? `${def.type} (default)` : 'Any') : o}</option>)}
        </select>
      </td>
      <td style={cellTd}>{condCell('Target Condition - Low')}</td>
      <td style={cellTd}>{condCell('Target Condition - High')}</td>
      <td style={cellTd}>
        <input style={inputStyle} value={wlRowVal(row, 'Target Grading Companies')} placeholder={def.companies || '—'} onChange={e => onPatch({ 'Target Grading Companies': e.target.value })} />
      </td>
      <td style={cellTd}>
        <input style={{ ...inputStyle, minWidth: 64 }} value={String(row['Target Price'] ?? '')} placeholder="$" onChange={e => onPatch({ 'Target Price': e.target.value })} />
      </td>
      <td style={cellTd}>
        <input style={{ ...inputStyle, minWidth: 120 }} value={String(row['Notes'] ?? '')} placeholder="—" onChange={e => onPatch({ 'Notes': e.target.value })} />
      </td>
      <td style={{ ...cellTd, whiteSpace: 'nowrap' }}>
        <button type="button" className="btn btn-sm btn-outline" title="Mark this card owned in its set" onClick={onBought}>✓ Bought</button>
      </td>
    </tr>
  );
}

function HeartIcon({ size = 14, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.2">
      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
    </svg>
  );
}

function CommentIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

type FeedEntry = {
  id: string;
  kind: 'wantlist-hit' | 'comment' | 'post';
  time: string;
  user: { name: string; handle: string; av: string; verified?: boolean };
  card?: { year: number; player: string; set: string; num: string; grade: string; colors: string[] };
  price?: number;
  action?: string;
  auctionEnds?: string;
  note?: string;
  target?: string;
  body?: string;
  photo?: boolean;
  likes: number;
  comments: number;
};

const MOCK_FEED: FeedEntry[] = [
  {
    id: 'p1', kind: 'wantlist-hit', time: '12 min ago',
    user: { name: 'Marcy Fernandez', handle: 'mfdiamond', av: 'M' },
    card: { year: 1968, player: 'Nolan Ryan RC', set: 'Topps', num: '#177', grade: 'PSA 4', colors: ['#b4462b', '#1b2a49'] },
    price: 2450, action: 'listed',
    note: 'Fresh from PSA. Open to trades for \'53 Topps hi-numbers.',
    likes: 24, comments: 6,
  },
  {
    id: 'p2', kind: 'comment', time: '1 hr ago',
    user: { name: 'Dale Rutherford', handle: 'drutherford', av: 'D' },
    target: 'your 1955 Koufax RC',
    body: 'That corner is sharper than any \'55 I\'ve seen. What book are you using on this one?',
    likes: 3, comments: 2,
  },
  {
    id: 'p3', kind: 'wantlist-hit', time: '3 hr ago',
    user: { name: 'Topps Vault', handle: 'toppsvault', av: 'T', verified: true },
    card: { year: 1953, player: 'Satchel Paige', set: 'Topps', num: '#220', grade: 'SGC 3', colors: ['#2f4a32', '#d9b668'] },
    price: 8900, action: 'auction', auctionEnds: '2d 14h',
    likes: 142, comments: 38,
  },
  {
    id: 'p4', kind: 'post', time: '5 hr ago',
    user: { name: 'Ellis Park', handle: 'ellispk', av: 'E' },
    body: 'Finally completed the \'75 Topps mini set. Eight years. Trading partner shoutout to @jbanks53 who sent me the last three needs.',
    photo: true, likes: 89, comments: 17,
  },
  {
    id: 'p5', kind: 'wantlist-hit', time: 'Yesterday',
    user: { name: 'Iris Nakamura', handle: 'irisn', av: 'I' },
    card: { year: 1962, player: 'Maury Wills', set: 'Topps', num: '#489', grade: 'Raw EX', colors: ['#1b2a49', '#f3ead3'] },
    price: 185, action: 'listed',
    note: 'Centering is off but corners are clean. Priced to move.',
    likes: 11, comments: 3,
  },
];

function FeedAvatar({ u, size = 38 }: { u: { name: string; av: string }; size?: number }) {
  const palette = ['#3d1f4a', '#e8742c', '#2d7a6e', '#c54a2c', '#e5b53d'];
  const color = palette[u.av.charCodeAt(0) % palette.length];
  const textColor = color === '#e5b53d' ? '#3d1f4a' : '#f5e9d0';
  return (
    <div style={{
      width: size, height: size, borderRadius: '50%',
      background: color, color: textColor,
      display: 'grid', placeItems: 'center',
      fontFamily: 'var(--font-display)', fontSize: size * 0.44,
      border: '2px solid var(--plum)', boxShadow: '0 2px 0 var(--plum)',
      flexShrink: 0,
    }}>
      {u.av}
    </div>
  );
}

function FeedItem({ item }: { item: FeedEntry }) {
  const [liked, setLiked] = useState(false);
  const likes = item.likes + (liked ? 1 : 0);

  if (item.kind === 'wantlist-hit' && item.card) {
    return (
      <article className="panel" style={{ padding: 16, display: 'flex', gap: 16 }}>
        <CardFace card={item.card} width={115} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <span className="chip chip-rust" style={{ fontSize: 10 }}>◆ Want-list match</span>
            {item.action === 'auction' && (
              <span className="chip chip-navy" style={{ fontSize: 10 }}>Auction · ends {item.auctionEnds}</span>
            )}
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', marginLeft: 'auto', fontWeight: 600 }}>{item.time}</span>
          </div>
          <h3 className="display" style={{ fontSize: 22, margin: '4px 0 2px', color: 'var(--plum)' }}>
            {item.card.year} {item.card.set} — {item.card.player}
          </h3>
          <div style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 8, fontWeight: 500 }}>
            {item.card.num} · {item.card.grade} · listed by{' '}
            <strong style={{ color: 'var(--plum)' }}>@{item.user.handle}</strong>
            {item.user.verified && <span style={{ color: 'var(--mustard)', marginLeft: 4 }}>✓</span>}
          </div>
          {item.note && (
            <p style={{ margin: '8px 0', fontSize: 13.5, color: 'var(--ink-soft)', fontStyle: 'italic', borderLeft: '3px solid var(--mustard)', paddingLeft: 12 }}>
              "{item.note}"
            </p>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, flexWrap: 'wrap' }}>
            <div className="stat-num" style={{ fontSize: 26, color: 'var(--orange)' }}>${item.price?.toLocaleString()}</div>
            <button className="btn btn-primary btn-sm">View listing</button>
            <button className="btn btn-outline btn-sm">Make offer</button>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 14, fontSize: 12, fontWeight: 600 }}>
              <button onClick={() => setLiked(!liked)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: liked ? 'var(--orange)' : 'var(--ink-mute)' }}>
                <HeartIcon size={13} filled={liked} /> {likes}
              </button>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--ink-mute)' }}>
                <CommentIcon size={13} /> {item.comments}
              </span>
            </div>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'comment') {
    return (
      <article className="panel" style={{ padding: 16, display: 'flex', gap: 12 }}>
        <FeedAvatar u={item.user} size={44} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, marginBottom: 4 }}>
            <strong style={{ color: 'var(--plum)' }}>{item.user.name}</strong>{' '}
            <span style={{ color: 'var(--ink-mute)' }}>commented on {item.target}</span>
            <span className="mono" style={{ float: 'right', fontSize: 10.5, color: 'var(--ink-mute)', fontWeight: 600 }}>{item.time}</span>
          </div>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--ink)', lineHeight: 1.5 }}>"{item.body}"</p>
          <div style={{ display: 'flex', gap: 12, marginTop: 10, fontSize: 11.5, fontWeight: 700, color: 'var(--ink-mute)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>
            <button style={{ color: 'inherit' }}>Reply</button>
            <button style={{ color: 'inherit' }}>Like</button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="panel" style={{ padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <FeedAvatar u={item.user} size={38} />
        <div>
          <div style={{ fontSize: 13 }}>
            <strong style={{ color: 'var(--plum)' }}>{item.user.name}</strong>
            <span style={{ color: 'var(--ink-mute)' }}> · @{item.user.handle}</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', fontWeight: 600 }}>{item.time}</div>
        </div>
      </div>
      <p style={{ margin: '0 0 12px', fontSize: 14.5, lineHeight: 1.55, color: 'var(--ink-soft)' }}>{item.body}</p>
      {item.photo && (
        <div className="halftone" style={{
          height: 220, borderRadius: 8, border: '2px solid var(--plum)',
          background: 'linear-gradient(135deg, #2d7a6e 0%, #3d1f4a 100%)',
          display: 'grid', placeItems: 'center',
          fontFamily: 'var(--font-display)', color: 'rgba(245,233,208,0.35)', fontSize: 32,
          marginBottom: 12,
        }}>
          [ photo ]
        </div>
      )}
      <div style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--ink-mute)', fontWeight: 600 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><HeartIcon size={13} /> {item.likes}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><CommentIcon size={13} /> {item.comments}</span>
      </div>
    </article>
  );
}

// The feed is eBay hits plus Vintage lots (the daily 1953-1980 lot scan). The other chips — All activity, Want-list hits,
// Comments, Following, Auctions — were either unbuilt ("coming soon") or
// surfaced feeds nobody opened, so the row was mostly a menu of dead ends. The
// eBay chip stays as the section's label rather than a control: there is
// nothing to switch to. The removed chips and their feeds are preserved in
// app/home/Saved/page.tsx.
function FeedSection() {
  // eBay hits (want-list cards) or Vintage lots (daily 1953-1980 lot scan).
  const [tab, setTab] = useState<'hits' | 'lots'>('hits');
  return (
    <section>
      <div className="section-head">
        <span className="eyebrow" style={{ fontSize: 12 }}>★ Your Feed ★</span>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" onClick={() => setTab('hits')} className={tab === 'hits' ? 'chip chip-rust' : 'chip'} style={{ cursor: 'pointer' }}>eBay hits</button>
        <button type="button" onClick={() => setTab('lots')} className={tab === 'lots' ? 'chip chip-rust' : 'chip'} style={{ cursor: 'pointer' }}>Vintage lots</button>
        {/* Pushed to the far edge so it reads as an account action rather than
            another feed filter. It moved here when the right-hand rail (which
            held the Account panel) was removed. */}
        <div style={{ marginLeft: 'auto' }}>
          <ChangePassword />
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {tab === 'hits' ? <EbayHitsFeed /> : <VintageLotsFeed />}
      </div>
    </section>
  );
}

// Change Password, lifted out of the removed right-hand rail's "★ Account ★"
// panel. Collapsed to a single button until opened; the form drops in beneath
// the feed header so it never pushes the feed around when closed.
function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function reset() {
    setError(''); setMessage(''); setNewPw(''); setConfirmPw('');
  }

  async function handleChangePassword() {
    setError('');
    setMessage('');
    if (newPw.length < 6) { setError('Password must be at least 6 characters.'); return; }
    if (newPw !== confirmPw) { setError('Passwords do not match.'); return; }
    setSaving(true);
    const supabase = createClient();
    const { error: updErr } = await supabase.auth.updateUser({ password: newPw });
    setSaving(false);
    if (updErr) {
      setError(updErr.message);
    } else {
      setMessage('Password updated.');
      setNewPw('');
      setConfirmPw('');
      setTimeout(() => { setOpen(false); setMessage(''); }, 1500);
    }
  }

  const fieldStyle: React.CSSProperties = {
    border: '1.5px solid var(--plum)', borderRadius: 6, padding: '5px 8px',
    fontFamily: 'var(--font-body)', fontSize: 12.5, color: 'var(--plum)',
    background: 'var(--cream)', width: '100%', boxSizing: 'border-box',
  };

  if (!open) {
    return (
      <button type="button" onClick={() => { reset(); setOpen(true); }} className="btn btn-ghost btn-sm">
        Change Password
      </button>
    );
  }

  return (
    <div className="panel-bordered" style={{ padding: 16, width: 260 }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>★ Change Password ★</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <div className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginBottom: 3 }}>New Password</div>
          <input type="password" value={newPw} onChange={e => setNewPw(e.target.value)} minLength={6} style={fieldStyle} autoComplete="new-password" />
        </div>
        <div>
          <div className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginBottom: 3 }}>Confirm Password</div>
          <input type="password" value={confirmPw} onChange={e => setConfirmPw(e.target.value)} minLength={6} style={fieldStyle} autoComplete="new-password" />
        </div>
        {error && (
          <div style={{ background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: 'var(--rust)', fontWeight: 600 }}>
            {error}
          </div>
        )}
        {message && (
          <div style={{ background: 'rgba(45,122,110,0.1)', border: '1.5px solid var(--teal)', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: 'var(--teal)', fontWeight: 600 }}>
            {message}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <button type="button" onClick={handleChangePassword} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : 'Update'}</button>
          <button type="button" onClick={() => { setOpen(false); reset(); }} className="btn btn-outline btn-sm">Cancel</button>
        </div>
      </div>
    </div>
  );
}
const FAVORITE_CARDS = [
  { id: 'f1', year: 1955, player: 'Sandy Koufax',     team: 'BKN', num: '#123',   grade: 'PSA 5',   colors: ['#c2342a', '#f4d06f'] },
  { id: 'f2', year: 1972, player: 'Roberto Clemente', team: 'PIT', num: '#309',   grade: 'SGC 7',   colors: ['#1b2a49', '#d9b668'] },
  { id: 'f3', year: 1975, player: 'Ron Cey',          team: 'LAD', num: '#390',   grade: 'PSA 8',   colors: ['#2f4a32', '#ece0be'] },
  { id: 'f4', year: 1954, player: 'Ted Williams',     team: 'BOS', num: '#1',     grade: 'PSA 4',   colors: ['#b4462b', '#1b2a49'] },
  { id: 'f5', year: 2001, player: 'Albert Pujols RC', team: 'STL', num: '#340',   grade: 'BGS 9.5', colors: ['#8f331d', '#f3ead3'] },
  { id: 'f6', year: 2011, player: 'Mike Trout RC',    team: 'LAA', num: '#US175', grade: 'PSA 10',  colors: ['#b8923a', '#1b2a49'] },
];

function CardFace({ card, width = 130 }: {
  card: typeof FAVORITE_CARDS[0];
  width?: number;
}) {
  const [hovered, setHovered] = useState(false);
  const [c1, c2] = card.colors;
  const height = Math.round(width * 1.4);
  const initials = card.player.replace(' RC', '').split(' ').map((s) => s[0]).slice(0, 2).join('');

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width, height, position: 'relative',
        background: 'var(--cream)',
        border: '2px solid var(--plum)',
        borderRadius: 8,
        overflow: 'hidden',
        transition: 'transform 0.18s, box-shadow 0.18s',
        transform: hovered ? 'translateY(-4px) rotate(-0.8deg)' : undefined,
        boxShadow: hovered ? '0 10px 0 var(--plum), 0 16px 24px rgba(42,20,52,0.2)' : '0 3px 0 var(--plum)',
      }}
    >
      <div style={{ position: 'absolute', inset: 5, border: `1.5px solid ${c1}`, borderRadius: 5 }} />
      <div className="halftone" style={{
        position: 'absolute', top: 10, left: 10, right: 10,
        height: height * 0.6,
        background: `radial-gradient(circle at 30% 30%, ${c2} 0%, ${c1} 100%)`,
        display: 'grid', placeItems: 'center',
        overflow: 'hidden', borderRadius: 3,
      }}>
        <span style={{ fontFamily: 'var(--font-display)', color: 'rgba(255,255,255,0.85)', fontSize: width * 0.34, mixBlendMode: 'overlay' }}>
          {initials}
        </span>
      </div>
      <div style={{
        position: 'absolute', left: 10, right: 10, top: height * 0.6 + 14,
        background: c1, color: 'var(--cream)', padding: '4px 6px',
        fontFamily: 'var(--font-display)', fontSize: Math.max(9, width * 0.095),
        lineHeight: 1.05, borderRadius: 4, textAlign: 'center',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        border: '1px solid var(--plum)',
      }}>
        {card.player.replace(' RC', '')}
      </div>
      <div style={{
        position: 'absolute', left: 10, right: 10, bottom: 8,
        display: 'flex', justifyContent: 'space-between',
        fontFamily: 'var(--font-mono)', fontSize: Math.max(7, width * 0.07),
        color: 'var(--plum)', fontWeight: 700, letterSpacing: '0.05em',
      }}>
        <span>{card.team}</span><span>{card.num}</span>
      </div>
      <div style={{
        position: 'absolute', top: 8, left: 12,
        fontFamily: 'var(--font-display)', fontSize: Math.max(8, width * 0.08),
        color: 'var(--plum)', background: 'var(--mustard)',
        padding: '1px 5px', border: '1px solid var(--plum)', borderRadius: 3,
      }}>
        '{String(card.year).slice(2)}
      </div>
      {card.grade && (
        <div style={{
          position: 'absolute', top: 8, right: 12,
          fontFamily: 'var(--font-mono)', fontSize: Math.max(7, width * 0.06),
          color: 'var(--cream)', background: c1,
          padding: '2px 5px', borderRadius: 3, fontWeight: 700,
        }}>
          {card.grade}
        </div>
      )}
    </div>
  );
}

function FavoriteLightbox({ images, startSlot, onClose }: {
  images: (string | null)[];
  startSlot: number;
  onClose: () => void;
}) {
  const filled = images
    .map((url, i) => ({ url, i }))
    .filter((x): x is { url: string; i: number } => x.url !== null);
  const [pos, setPos] = useState(() => {
    const idx = filled.findIndex(f => f.i === startSlot);
    return idx >= 0 ? idx : 0;
  });
  if (filled.length === 0) return null;
  const current = filled[pos];
  const arrowBtn = (disabled: boolean): React.CSSProperties => ({
    background: 'rgba(42,20,52,0.7)', color: 'var(--cream)',
    border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 24,
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.25 : 1, lineHeight: 1,
  });
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(42,20,52,0.9)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={onClose}>
      <div style={{ position: 'relative', padding: 16 }} onClick={e => e.stopPropagation()}>
        <img loading="lazy" decoding="async" src={current.url} alt="Favorite card" style={{ maxWidth: '80vw', maxHeight: '80vh', borderRadius: 12, display: 'block' }} />
        {filled.length > 1 && (
          <div style={{ position: 'absolute', top: '50%', left: 0, right: 0, transform: 'translateY(-50%)', display: 'flex', justifyContent: 'space-between', padding: '0 4px' }}>
            <button type="button" onClick={e => { e.stopPropagation(); setPos(p => Math.max(0, p - 1)); }} disabled={pos === 0} style={arrowBtn(pos === 0)}>‹</button>
            <button type="button" onClick={e => { e.stopPropagation(); setPos(p => Math.min(filled.length - 1, p + 1)); }} disabled={pos === filled.length - 1} style={arrowBtn(pos === filled.length - 1)}>›</button>
          </div>
        )}
        <div style={{ position: 'absolute', top: 4, right: 4, display: 'flex', gap: 6, alignItems: 'center' }}>
          {filled.length > 1 && (
            <span className="mono" style={{ fontSize: 10, color: 'var(--cream)', fontWeight: 700, padding: '3px 8px', background: 'rgba(42,20,52,0.7)', borderRadius: 6 }}>
              {pos + 1} / {filled.length}
            </span>
          )}
          <button type="button" onClick={onClose} className="btn btn-sm">✕ Close</button>
        </div>
      </div>
    </div>
  );
}

function FavoriteFrame({ card, imageUrl, slotIdx, userId, onImageChange, onLightboxOpen }: {
  card: typeof FAVORITE_CARDS[0];
  imageUrl: string | null;
  slotIdx: number;
  userId: string;
  onImageChange: (slotIdx: number, url: string | null) => void;
  onLightboxOpen: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const width = 130;
  const height = Math.round(width * 1.4);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const supabase = createClient();
    const path = `${userId}/favorites/${slotIdx}`;
    const { error } = await uploadCardImageWithThumb(supabase, path, file, { upsert: true });
    if (error) { alert('Upload failed: ' + error.message); setUploading(false); return; }
    const { data } = supabase.storage.from('card-images').getPublicUrl(path);
    onImageChange(slotIdx, data.publicUrl + `?t=${Date.now()}`);
    setUploading(false);
    e.target.value = '';
  }

  async function handleDelete() {
    const supabase = createClient();
    await supabase.storage.from('card-images').remove([`${userId}/favorites/${slotIdx}`]);
    onImageChange(slotIdx, null);
  }

  const btnStyle: React.CSSProperties = {
    background: 'var(--cream)', color: 'var(--plum)',
    border: '2px solid var(--plum)', borderRadius: '50%',
    width: 34, height: 34, display: 'grid', placeItems: 'center',
    cursor: 'pointer', fontSize: 15,
  };

  if (imageUrl) {
    return (
      <div style={{ width, height, position: 'relative', borderRadius: 8, overflow: 'hidden', border: '2px solid var(--plum)', boxShadow: '0 3px 0 var(--plum)' }}
        onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <img loading="lazy" decoding="async" src={imageUrl} alt="Favorite card" onClick={onLightboxOpen}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', cursor: 'pointer' }} />
        {hovered && (
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(42,20,52,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <button type="button" onClick={e => { e.stopPropagation(); inputRef.current?.click(); }} style={btnStyle} title="Change image">
              <CameraIcon size={14} />
            </button>
            <button type="button" onClick={e => { e.stopPropagation(); handleDelete(); }} style={btnStyle} title="Remove">✕</button>
          </div>
        )}
        <input ref={inputRef} type="file" accept="image/*" onChange={handleUpload} style={{ display: 'none' }} />
      </div>
    );
  }

  return (
    <div style={{ position: 'relative' }}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <CardFace card={card} width={width} />
      {(hovered || uploading) && (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(42,20,52,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8 }}>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
            style={{ ...btnStyle, width: 40, height: 40 }}>
            {uploading ? '…' : <CameraIcon size={16} />}
          </button>
        </div>
      )}
      <input ref={inputRef} type="file" accept="image/*" onChange={handleUpload} style={{ display: 'none' }} />
    </div>
  );
}

function FavoritesShowcase({ userId }: { userId: string }) {
  const [images, setImages] = useState<(string | null)[]>(Array(6).fill(null));
  const [lightboxSlot, setLightboxSlot] = useState<number | null>(null);

  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    async function load() {
      const { data } = await supabase
        .from('user_profiles')
        .select('favorite_cards')
        .eq('user_id', userId)
        .single();
      if (data?.favorite_cards && Array.isArray(data.favorite_cards)) {
        setImages(Array(6).fill(null).map((_, i) => (data.favorite_cards as (string | null)[])[i] ?? null));
      }
    }
    load();
  }, [userId]);

  async function handleImageChange(slotIdx: number, url: string | null) {
    const next = images.map((u, i) => (i === slotIdx ? url : u));
    setImages(next);
    const supabase = createClient();
    await supabase.from('user_profiles').upsert({ user_id: userId, favorite_cards: next });
  }

  return (
    <section style={{ marginBottom: 32 }}>
      <div className="section-head">
        <span className="eyebrow" style={{ fontSize: 12 }}>★ The Showcase ★</span>
      </div>
      <div style={{
        position: 'relative', padding: '32px 20px 24px',
        background: 'var(--plum)', border: '2px solid var(--plum)',
        borderRadius: 16, boxShadow: '0 4px 0 var(--plum-deep)', overflow: 'hidden',
      }}>
        <svg viewBox="0 0 800 320" preserveAspectRatio="xMidYMid slice"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.55 }}>
          <g transform="translate(400 320)">
            {Array.from({ length: 14 }).map((_, i) => {
              const a = -Math.PI + (i / 13) * Math.PI;
              const c = i % 2 === 0 ? '#e5b53d' : '#e8742c';
              return <polygon key={i} points="-42,0 42,0 0,-700" fill={c} opacity="0.35"
                transform={`rotate(${(a * 180) / Math.PI})`} />;
            })}
          </g>
          {([[60,40,8],[740,60,10],[120,180,6],[700,200,7]] as [number,number,number][]).map(([x,y,s],i) => (
            <polygon key={i}
              points={`${x},${y-s} ${x+s/3},${y-s/3} ${x+s},${y} ${x+s/3},${y+s/3} ${x},${y+s} ${x-s/3},${y+s/3} ${x-s},${y} ${x-s/3},${y-s/3}`}
              fill="#e5b53d" />
          ))}
        </svg>
        <div style={{ position: 'relative', textAlign: 'center', marginBottom: 20 }}>
          <div className="wordmark" style={{ fontSize: 52, color: 'var(--orange)', textShadow: '3px 3px 0 var(--mustard), 6px 6px 0 var(--plum-deep)' }}>
            Favorite Cards
          </div>
        </div>
        <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 16 }}>
          {FAVORITE_CARDS.map((card, i) => (
            <div key={card.id} style={{ transform: `rotate(${(i % 2 === 0 ? -1 : 1) * (1.2 + (i % 3) * 0.5)}deg)` }}>
              <FavoriteFrame
                card={card}
                imageUrl={images[i]}
                slotIdx={i}
                userId={userId}
                onImageChange={handleImageChange}
                onLightboxOpen={() => setLightboxSlot(i)}
              />
            </div>
          ))}
        </div>
      </div>
      {lightboxSlot !== null && (
        <FavoriteLightbox images={images} startSlot={lightboxSlot} onClose={() => setLightboxSlot(null)} />
      )}
    </section>
  );
}

const SET_COLORS = ['#e8742c', '#2d7a6e', '#3d1f4a', '#e5b53d', '#c54a2c', '#2d7a6e', '#e8742c', '#3d1f4a'];

// The full set card, brought over from the retired "My Shelf" page. It carries
// three controls that existed nowhere else at this density: the delete button,
// the share toggle, and the purpose picker behind the coloured badge. Losing
// them was the main risk in dropping that page, so the whole card came across
// rather than just its looks.
function SetCard({
  s,
  colorIndex,
  onDelete,
  onPurposeChange,
  onToggleShare,
}: {
  s: SetRow;
  colorIndex: number;
  onDelete: (slug: string, title: string) => void;
  onPurposeChange: (slug: string, next: Exclude<PurposeFilter, 'all'>) => void;
  onToggleShare: (slug: string, currentlyShared: boolean) => void;
}) {
  const color = SET_COLORS[colorIndex % SET_COLORS.length];
  const pct = s.owned_pct || 0;
  const owned = s.owned_count || 0;
  const gainLoss = s.gain_loss || 0;
  const yearShort = s.year ? `'${String(s.year).slice(2)}` : '—';
  const currentPurpose = (s.purpose || 'personal') as Exclude<PurposeFilter, 'all'>;
  const [pickerOpen, setPickerOpen] = useState(false);

  const donutData = [
    { name: 'Owned',  value: Math.round(pct * 10) / 10 },
    { name: 'Needed', value: Math.round(Math.max(0, 100 - pct) * 10) / 10 },
  ];

  return (
    <div className="panel-bordered" style={{ padding: '18px 20px', position: 'relative' }}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <div style={{
          width: 58, height: 58,
          background: color, color: 'var(--cream)',
          display: 'grid', placeItems: 'center',
          fontFamily: 'var(--font-display)', fontSize: 20,
          borderRadius: 10, border: '2px solid var(--plum)',
          boxShadow: '0 2px 0 var(--plum)', flexShrink: 0,
        }}>
          {yearShort}
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <Link href={`/set/${encodeURIComponent(s.slug)}`} style={{ textDecoration: 'none' }}>
            <div className="display" style={{
              fontSize: 17, color: 'var(--plum)', marginBottom: 2,
              lineHeight: 1.1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>
              {s.title}
            </div>
          </Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
            <div className="eyebrow" style={{ fontSize: 9.5, color: 'var(--orange)' }}>
              {[s.year, s.brand].filter(Boolean).join(' · ')}
            </div>
            <div style={{ position: 'relative' }}>
              <button type="button"
                onClick={() => setPickerOpen(o => !o)}
                title="Click to change set category"
                style={{
                  fontSize: 8.5, fontWeight: 700, letterSpacing: '0.08em',
                  padding: '2px 8px 2px 6px', borderRadius: 100,
                  background: PURPOSE_BADGE_BG[currentPurpose], color: PURPOSE_BADGE_FG[currentPurpose],
                  textTransform: 'uppercase', border: 'none', cursor: 'pointer',
                  display: 'inline-flex', alignItems: 'center', gap: 3,
                }}>
                {PURPOSE_LABELS[currentPurpose]}
                <span style={{ fontSize: 7, opacity: 0.85, lineHeight: 1 }}>▾</span>
              </button>
              {pickerOpen && (
                <>
                  <div
                    onClick={() => setPickerOpen(false)}
                    style={{ position: 'fixed', inset: 0, zIndex: 25 }}
                  />
                  <div style={{
                    position: 'absolute', top: 'calc(100% + 4px)', left: 0,
                    background: 'var(--cream)', border: '1.5px solid var(--plum)',
                    borderRadius: 8, padding: 4, zIndex: 26,
                    boxShadow: '0 6px 18px rgba(42,20,52,0.2)',
                    display: 'flex', flexDirection: 'column', gap: 2, minWidth: 130,
                  }}>
                    {(['personal', 'inventory', 'for-sale'] as const).map(opt => {
                      const isCurrent = opt === currentPurpose;
                      return (
                        <button key={opt} type="button"
                          onClick={() => { setPickerOpen(false); if (!isCurrent) onPurposeChange(s.slug, opt); }}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 6,
                            padding: '6px 10px', borderRadius: 6, border: 'none',
                            background: isCurrent ? 'var(--paper)' : 'transparent',
                            fontFamily: 'var(--font-body)', fontSize: 11.5, fontWeight: 700,
                            color: 'var(--plum)', cursor: isCurrent ? 'default' : 'pointer',
                            textAlign: 'left',
                          }}
                          onMouseEnter={e => { if (!isCurrent) (e.currentTarget as HTMLElement).style.background = 'var(--paper)'; }}
                          onMouseLeave={e => { if (!isCurrent) (e.currentTarget as HTMLElement).style.background = 'transparent'; }}>
                          <span style={{
                            width: 9, height: 9, borderRadius: 100,
                            background: PURPOSE_BADGE_BG[opt],
                            border: '1px solid var(--plum)',
                            flexShrink: 0,
                          }} />
                          {PURPOSE_LABELS[opt]}
                          {isCurrent && <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--teal)' }}>✓</span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="progress" style={{ marginBottom: 6 }}>
            <span style={{ width: `${Math.min(100, pct)}%`, background: color }} />
          </div>
          <div style={{
            display: 'flex', justifyContent: 'space-between',
            fontFamily: 'var(--font-mono)', fontSize: 12,
            color: 'var(--ink-soft)', fontWeight: 600, letterSpacing: '0.04em',
          }}>
            <span>{owned} / {s.row_count || 0} cards</span>
            <span>{pct.toFixed(1)}%</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 12 }}>
            {[
              { label: 'Cost',      value: fmtCurrency(s.total_cost) },
              { label: 'Value',     value: fmtCurrency(s.total_value) },
              { label: 'Gain/Loss', value: fmtCurrency(gainLoss), gain: gainLoss },
            ].map(({ label, value, gain }) => (
              <div key={label} style={{
                background: 'var(--paper)', border: '1.5px solid var(--plum)',
                borderRadius: 10, padding: '7px 10px',
              }}>
                <div className="eyebrow" style={{ fontSize: 9, color: 'var(--ink-mute)', marginBottom: 2 }}>
                  {label}
                </div>
                <div className="mono" style={{
                  fontSize: 12, fontWeight: 700,
                  color: gain === undefined ? 'var(--ink)' : gain >= 0 ? 'var(--teal)' : 'var(--rust)',
                }}>
                  {value}
                </div>
              </div>
            ))}
          </div>

          {s.updated_at && (
            <div className="mono" style={{ fontSize: 10, color: 'var(--ink-mute)', fontWeight: 600, marginTop: 8 }}>
              Updated {new Date(s.updated_at).toLocaleString()}
            </div>
          )}
        </div>

        <div style={{ flexShrink: 0, textAlign: 'center' }}>
          <div style={{ width: 80, height: 80 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Tooltip formatter={(v: number) => `${v}%`} />
                <Pie data={donutData} dataKey="value" nameKey="name" innerRadius={26} outerRadius={38} stroke="none">
                  {donutData.map((_, idx) => (
                    <Cell key={idx} fill={DONUT_COLORS[idx % DONUT_COLORS.length]} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="eyebrow" style={{ fontSize: 8, color: 'var(--ink-mute)', marginTop: 2 }}>Owned</div>
        </div>
      </div>

      {(() => {
        const isShared = !!s.share_token;
        return (
          <button
            type="button"
            onClick={() => onToggleShare(s.slug, isShared)}
            title={isShared ? 'Public — click to make private' : 'Private — click to share with the community'}
            style={{
              position: 'absolute', top: 10, right: 46,
              padding: '4px 10px', height: 28,
              display: 'inline-flex', alignItems: 'center', gap: 5,
              fontSize: 10, fontWeight: 700, letterSpacing: '0.06em',
              lineHeight: 1, textTransform: 'uppercase',
              fontFamily: 'var(--font-mono)',
              color: isShared ? 'var(--cream)' : 'var(--ink-mute)',
              background: isShared ? 'var(--orange)' : 'var(--paper)',
              border: `1.5px solid ${isShared ? 'var(--orange)' : 'var(--rule)'}`,
              borderRadius: 100, cursor: 'pointer',
            }}
            aria-label={isShared ? `Unshare set ${s.title}` : `Share set ${s.title}`}
            aria-pressed={isShared}
          >
            <span aria-hidden="true">{isShared ? '🔗' : '🔒'}</span>
            {isShared ? 'Shared' : 'Share'}
          </button>
        );
      })()}

      <button
        type="button"
        onClick={() => onDelete(s.slug, s.title)}
        title="Delete this set"
        style={{
          position: 'absolute', top: 10, right: 10,
          width: 28, height: 28, padding: 0,
          display: 'grid', placeItems: 'center',
          fontSize: 13, lineHeight: 1,
          color: 'var(--rust)', background: 'var(--paper)',
          border: '1.5px solid var(--rust)', borderRadius: 100,
          cursor: 'pointer',
        }}
        aria-label={`Delete set ${s.title}`}
      >
        🗑
      </button>
    </div>
  );
}

function SetsInProgress({
  sets,
  onDelete,
  onPurposeChange,
  onToggleShare,
}: {
  sets: SetRow[];
  onDelete: (slug: string, title: string) => void;
  onPurposeChange: (slug: string, next: Exclude<PurposeFilter, 'all'>) => void;
  onToggleShare: (slug: string, currentlyShared: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [purposeFilter, setPurposeFilter] = useState<PurposeFilter>('all');
  const [showAll, setShowAll] = useState(false);

  const sorted = useMemo(() => {
    const arr = [...sets].sort((a, b) => (a.year || 0) - (b.year || 0) || (a.brand || '').localeCompare(b.brand || ''));
    const purposed = purposeFilter === 'all'
      ? arr
      : arr.filter(s => (s.purpose || 'personal') === purposeFilter);
    const q = search.trim().toLowerCase();
    if (!q) return purposed;
    return purposed.filter(s => {
      const hay = `${s.title} ${s.year || ''} ${s.brand || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sets, search, purposeFilter]);

  // Counts come from the unfiltered list so the pills always show how many
  // sets each category holds, not how many survive the current search.
  const purposeCounts = useMemo(() => {
    const c: Record<PurposeFilter, number> = { all: sets.length, personal: 0, inventory: 0, 'for-sale': 0 };
    for (const s of sets) c[(s.purpose || 'personal') as Exclude<PurposeFilter, 'all'>]++;
    return c;
  }, [sets]);

  if (sets.length === 0) {
    return (
      <section style={{ marginBottom: 32 }}>
        <div className="section-head">
          <span className="eyebrow" style={{ fontSize: 12 }}>★ Sets in Progress ★</span>
        </div>
        <div className="panel-bordered" style={{
          padding: '32px 24px', textAlign: 'center', borderStyle: 'dashed',
        }}>
          <div className="display" style={{ fontSize: 18, color: 'var(--plum)', marginBottom: 6 }}>
            No sets yet
          </div>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.55 }}>
            Import a CSV to start tracking your progress, want list, and value here.
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <Link href="/set/new" className="btn btn-primary btn-sm">+ New Upload</Link>
            <Link href="/items" className="btn btn-outline btn-sm">📦 Singles &amp; Items</Link>
            <Link href="/shared" className="btn btn-outline btn-sm">Community Sets</Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section style={{ marginBottom: 32 }}>
      {/* Not `.section-head`: that class appends the gradient rule as its LAST
          child, which with a search box, filter pills and a button on the row
          would strand the bar past the button. Rendering the rule explicitly
          puts it where it belongs — between the title and the controls. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <span className="eyebrow" style={{ fontSize: 12 }}>★ Sets in Progress ★</span>
        <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>
          {sorted.length}{sorted.length !== sets.length ? ` of ${sets.length}` : ''}
        </span>
        <span aria-hidden="true" style={{
          flex: 1, minWidth: 20, height: 3, borderRadius: 2, alignSelf: 'center',
          background: 'linear-gradient(90deg, var(--orange) 0%, var(--mustard) 50%, var(--teal) 100%)',
        }} />
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Filter by title / year / brand…"
          style={{
            padding: '6px 12px', minWidth: 200, maxWidth: 280,
            border: '1.5px solid var(--plum)', borderRadius: 100,
            background: 'var(--cream)', color: 'var(--plum)',
            fontFamily: 'var(--font-body)', fontSize: 12.5,
          }} />

        {/* Category pills, sitting to the right of the search box. Search
            narrows within a category rather than replacing it — the two filters
            compose, so "Inventory" + "topps" gives inventory Topps sets. A
            category with no sets is hidden rather than shown at zero. */}
        <div style={{
          display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0,
          padding: '4px 8px', borderRadius: 100,
          background: 'var(--paper)', border: '1.5px solid var(--rule)',
        }}>
          {(['all', 'personal', 'inventory', 'for-sale'] as const).map(id => {
            const count = purposeCounts[id];
            if (id !== 'all' && count === 0) return null;
            const active = purposeFilter === id;
            const label = id === 'all' ? 'All' : PURPOSE_LABELS[id];
            return (
              <button key={id} type="button" onClick={() => setPurposeFilter(id)}
                aria-pressed={active}
                style={{
                  fontSize: 10.5, fontWeight: 700, letterSpacing: '0.05em',
                  padding: '3px 10px', borderRadius: 100,
                  background: active ? 'var(--plum)' : 'transparent',
                  color: active ? 'var(--mustard)' : 'var(--plum)',
                  border: active ? '1.5px solid var(--plum)' : '1.5px solid transparent',
                  cursor: 'pointer', whiteSpace: 'nowrap',
                }}>
                {label} <span style={{ opacity: 0.7, marginLeft: 2 }}>({count})</span>
              </button>
            );
          })}
        </div>

        <Link href="/items" className="btn btn-outline btn-sm" style={{ flexShrink: 0 }}
          title="Singles, boxes and other items you track outside a set">📦 Singles &amp; Items</Link>
        <Link href="/set/new" className="btn btn-primary btn-sm" style={{ flexShrink: 0 }}>+ New Upload</Link>
      </div>

      {sorted.length === 0 ? (
        <div className="panel" style={{ padding: 24, textAlign: 'center', color: 'var(--ink-mute)', fontSize: 13 }}>
          No sets match that filter.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(480px, 1fr))', gap: 16 }}>
          {(showAll ? sorted : sorted.slice(0, 10)).map((s, i) => (
            <SetCard
              key={s.slug}
              s={s}
              colorIndex={i}
              onDelete={onDelete}
              onPurposeChange={onPurposeChange}
              onToggleShare={onToggleShare}
            />
          ))}
        </div>
      )}
      {sorted.length > 10 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
          <button type="button" onClick={() => setShowAll(s => !s)} className="btn btn-ghost btn-sm">
            {showAll ? `↑ Show first 10` : `↓ Show all ${sorted.length}`}
          </button>
        </div>
      )}
    </section>
  );
}

const MOCK_ACTIVITY = [
  { id: 'a1', text: "Dale commented on your 1955 Koufax", time: "1h", dot: "#b4462b" },
  { id: 'a2', text: "3 new want list matches", time: "3h", dot: "#b8923a" },
  { id: 'a3', text: "Ellis tagged you in a post", time: "5h", dot: "#2f4a32" },
  { id: 'a4', text: "Trade offer from @toppsvault", time: "1d", dot: "#1b2a49" },
  { id: 'a5', text: "Marcy liked your 1972 Clemente", time: "2d", dot: "#b4462b" },
];

type CollectorProfile = { display_name: string; handle: string; bio: string; city: string; team: string; favorite_players: string; chasing: string; value_private: boolean; profile_shared: boolean; cover_position_x: number; cover_position_y: number; cover_zoom: number; cover_fit: 'cover' | 'contain'; };
const EMPTY_PROFILE: CollectorProfile = { display_name: '', handle: '', bio: '', city: '', team: '', favorite_players: '', chasing: '', value_private: false, profile_shared: true, cover_position_x: 50, cover_position_y: 50, cover_zoom: 1.0, cover_fit: 'cover' };

// The right-hand rail ("★ The Collector ★" profile panel + "★ Account ★")
// was removed so the feed, sets and showcase run the full page width. Its
// only surviving piece is Change Password, now in the Your Feed header as
// <ChangePassword>. The whole rail, including the collector-profile edit
// form, is preserved in app/home/Saved/page.tsx.

const PROFILE_TABS = ['Home', 'Collection', 'Want List', 'Activity'];

function SubNav({ active, setActive }: { active: string; setActive: (t: string) => void }) {
  return (
    <div style={{
      maxWidth: 1280, margin: '28px auto 0', padding: '0 28px',
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 28,
    }}>
      <div className="tabs">
        {PROFILE_TABS.map((t) => (
          <button key={t} className="tab" aria-selected={active === t} onClick={() => setActive(t)}>{t}</button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="chip">Share profile</button>
        <button className="chip">Edit page</button>
      </div>
    </div>
  );
}

// The "My Shelf" nav link is gone with the page it pointed at — its sets now
// render in Sets in Progress on this very page, so a link back here read as a
// link to nowhere.

function TopNav({ isAdmin, canSell, wantsToSell, termsAccepted, onLogout }: { isAdmin: boolean; canSell: boolean; wantsToSell: boolean; termsAccepted: boolean; onLogout: () => void }) {
  // canSell here means "the admin granted selling". The full unlock for
  // seller tools (My Listings, FB Sales) requires termsAccepted too — until
  // then we surface a single 'Accept Seller Terms' link instead.
  const sellerActive = canSell && termsAccepted;
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [fbSalesOpen, setFbSalesOpen] = useState(false);
  function submitSearch() {
    const q = searchQuery.trim();
    if (!q) return;
    router.push(`/search?q=${encodeURIComponent(q)}`);
  }
  return (
    <header style={{
      position: 'sticky', top: 0, zIndex: 50,
      background: 'rgba(248, 236, 208, 0.94)', backdropFilter: 'blur(8px)',
      WebkitBackdropFilter: 'blur(8px)', borderBottom: '3px solid var(--plum)',
    }}>
      <div style={{ maxWidth: 1280, margin: '0 auto', padding: '10px 28px', display: 'flex', alignItems: 'center', gap: 28 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <SCLogo size={44} />
          <div style={{ lineHeight: 0.95 }}>
            <div className="wordmark" style={{ fontSize: 22, color: 'var(--orange)' }}>Sports</div>
            <div className="display" style={{ fontSize: 13, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
          </div>
        </div>
        <nav style={{ display: 'flex', gap: 22, fontSize: 11.5, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
          <Link href="/members" style={{
            color: 'inherit',
            cursor: 'pointer',
            textDecoration: 'none',
          }}>
            Members
          </Link>
          <Link href="/marketplace" style={{
            color: 'inherit',
            cursor: 'pointer',
            textDecoration: 'none',
          }}>
            Marketplace
          </Link>
          {sellerActive && (
            <Link href="/listings" style={{
              color: 'inherit',
              cursor: 'pointer',
              textDecoration: 'none',
            }}>
              My Listings
            </Link>
          )}
          {sellerActive && (
            <button type="button" onClick={() => setFbSalesOpen(true)}
              style={{
                color: 'inherit', cursor: 'pointer', background: 'transparent', border: 0, padding: 0,
                font: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit',
              }}>
              FB Sales
            </button>
          )}
          {canSell && !termsAccepted && (
            <Link href="/seller-terms" style={{
              color: 'var(--orange)',
              cursor: 'pointer',
              textDecoration: 'none',
              fontWeight: 700,
            }}>
              🏷️ Accept Seller Terms
            </Link>
          )}
          <Link href="/purchases" style={{
            color: 'inherit',
            cursor: 'pointer',
            textDecoration: 'none',
          }}>
            My Purchases
          </Link>
          {!canSell && !wantsToSell && (
            <Link href="/apply" style={{
              color: 'var(--orange)',
              cursor: 'pointer',
              textDecoration: 'none',
            }}>
              Apply to Sell
            </Link>
          )}
          {!canSell && wantsToSell && (
            <span style={{
              color: 'var(--ink-mute)',
              fontStyle: 'italic',
              cursor: 'help',
            }}
              title="Your seller application is in review. Buying access is unaffected.">
              ⏳ Selling Pending
            </span>
          )}
          {isAdmin && (
            <Link href="/admin" style={{
              color: 'var(--orange)',
              cursor: 'pointer',
              textDecoration: 'none',
            }}>
              ★ Admin
            </Link>
          )}
        </nav>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '7px 14px',
            border: '2px solid var(--plum)', borderRadius: 100, background: 'var(--cream)', width: 260,
          }}>
            <SearchIcon size={14} />
            <input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') submitSearch(); }}
              placeholder="Find cards, listings, collectors…"
              style={{
                border: 'none', outline: 'none', background: 'transparent',
                fontFamily: 'var(--font-body)', fontSize: 12.5, flex: 1, color: 'var(--plum)',
              }}
            />
            <span className="mono" style={{ fontSize: 10, color: 'var(--plum)', padding: '1px 5px', background: 'var(--mustard)', borderRadius: 4, fontWeight: 700, flexShrink: 0 }}>⏎</span>
          </div>
          <button
            onClick={() => router.push('/home?feed=wantlist')}
            style={{ position: 'relative', padding: 8, color: 'var(--plum)' }}
            title="New want-list hits"
          >
            <BellIcon size={18} />
            <span style={{ position: 'absolute', top: 5, right: 5, width: 9, height: 9, borderRadius: '50%', background: 'var(--orange)', border: '2px solid var(--cream)' }} />
          </button>
          <CartIcon />
          <button className="btn btn-ghost btn-sm" onClick={onLogout}>Sign out</button>
        </div>
      </div>
      {fbSalesOpen && (
        <FbSalesPicker
          onAuctions={() => { setFbSalesOpen(false); router.push('/fb-auctions'); }}
          onClaim={() => { setFbSalesOpen(false); router.push('/fb-claim-sales'); }}
          onInvoices={() => { setFbSalesOpen(false); router.push('/fb-auctions/invoices'); }}
          onClose={() => setFbSalesOpen(false)}
        />
      )}
    </header>
  );
}

function FbSalesPicker({ onAuctions, onClaim, onInvoices, onClose }: {
  onAuctions: () => void; onClaim: () => void; onInvoices: () => void; onClose: () => void;
}) {
  // Render via portal so the modal escapes the sticky header's stacking
  // context (the header uses backdrop-filter, which clips fixed children).
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted || typeof document === 'undefined') return null;
  return createPortal(
    <div onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '60px 20px', overflowY: 'auto',
      }}>
      <div onClick={e => e.stopPropagation()} className="panel-bordered"
        style={{ width: '100%', maxWidth: 540, padding: 28, background: 'var(--cream)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
          <div className="display" style={{ fontSize: 22, color: 'var(--plum)', flex: 1 }}>FB Sales</div>
          <button type="button" onClick={onClose} className="btn btn-outline btn-sm">✕ Close</button>
        </div>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 20 }}>
          Which kind of Facebook sale do you want to manage?
        </p>
        <div style={{ display: 'grid', gap: 12 }}>
          <button type="button" onClick={onAuctions}
            className="panel-bordered"
            style={{
              padding: '18px 20px', textAlign: 'left', background: 'var(--paper)',
              cursor: 'pointer', border: '1.5px solid var(--rule)', borderRadius: 12,
            }}>
            <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 4 }}>
              🔨 Auctions
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Bidding-style sales with current high bid per lot.</div>
          </button>
          <button type="button" onClick={onClaim}
            className="panel-bordered"
            style={{
              padding: '18px 20px', textAlign: 'left', background: 'var(--paper)',
              cursor: 'pointer', border: '1.5px solid var(--rule)', borderRadius: 12,
            }}>
            <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 4 }}>
              🏷 Claim Sales
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Fixed-price multi-lot posts where buyers claim in the comments.</div>
          </button>
          <button type="button" onClick={onInvoices}
            className="panel-bordered"
            style={{
              padding: '18px 20px', textAlign: 'left', background: 'var(--paper)',
              cursor: 'pointer', border: '1.5px solid var(--rule)', borderRadius: 12,
            }}>
            <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 4 }}>
              🧾 Invoices
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Combined invoices per buyer across every ended auction &amp; claim sale — mark paid in one click.</div>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function HomePage() {
  const BOOTSTRAP_ADMIN_EMAIL = 'jbanks@sports-collective.com';
  const [userId, setUserId] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [canSell, setCanSell] = useState(false);
  const [wantsToSell, setWantsToSell] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sets, setSets] = useState<SetRow[]>([]);
  const [itemTotals, setItemTotals] = useState({ cards: 0, value: 0 });
  const [avatar, setAvatar] = useState<string | null>(null);
  const [cover, setCover] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('Home');
  const [showWantList, setShowWantList] = useState(false);
  const [profile, setProfile] = useState<CollectorProfile>(EMPTY_PROFILE);
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      setUserId(user.id);
            const { data: profileData } = await supabase.from('user_profiles')
        .select('display_name, handle, bio, city, team, favorite_players, chasing, avatar_url, cover_url, is_admin, can_sell, wants_to_sell, seller_terms_accepted_at, value_private, profile_shared, cover_position_x, cover_position_y, cover_zoom, cover_fit')
        .eq('user_id', user.id).single();
      if (profileData) {
        setProfile({
          display_name: profileData.display_name || '', handle: profileData.handle || '',
          bio: profileData.bio || '', city: profileData.city || '',
          team: profileData.team || '', favorite_players: profileData.favorite_players || '',
          chasing: profileData.chasing || '',
          value_private: !!profileData.value_private,
          profile_shared: profileData.profile_shared !== false,  // default true
          cover_position_x: profileData.cover_position_x != null ? Number(profileData.cover_position_x) : 50,
          cover_position_y: profileData.cover_position_y != null ? Number(profileData.cover_position_y) : 50,
          cover_zoom: profileData.cover_zoom != null ? Number(profileData.cover_zoom) : 1.0,
          cover_fit: profileData.cover_fit === 'contain' ? 'contain' : 'cover',
        });
        if (profileData.avatar_url) setAvatar(profileData.avatar_url);
        if (profileData.cover_url) setCover(profileData.cover_url);
        const adminFlag = !!profileData.is_admin || user.email === BOOTSTRAP_ADMIN_EMAIL;
        setIsAdmin(adminFlag);
        setCanSell(!!profileData.can_sell || adminFlag);
        setWantsToSell(!!profileData.wants_to_sell);
        setTermsAccepted(!!profileData.seller_terms_accepted_at || adminFlag);
      } else {
        setIsAdmin(user.email === BOOTSTRAP_ADMIN_EMAIL);
      }
      const { data } = await supabase
        .from('sets')
        .select('slug, title, year, brand, row_count, owned_count, owned_pct, total_cost, total_value, gain_loss, updated_at, share_token, purpose')
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false });
      if (data) setSets(data as SetRow[]);
      // Singles & Items count toward the totals too. Not-owned lines (listed
      // or sold) are left out, like a Not Owned set row.
      const { data: itemData } = await supabase
        .from('collection_items')
        .select('*')
        .eq('user_id', user.id);
      const owned = ((itemData || []) as { qty: unknown; value: unknown; owned?: boolean | null }[])
        .filter(i => i.owned !== false);
      setItemTotals({
        cards: owned.reduce((n, i) => n + (Number(i.qty) || 0), 0),
        value: owned.reduce((n, i) => n + (Number(i.qty) || 0) * (Number(i.value) || 0), 0),
      });
      setLoading(false);
    }
    load();
  }, [router]);

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
  }

  // Set-level actions, moved here with the cards from the retired "My Shelf"
  // page. Deleting a set is still only possible from a set card, so this had
  // to come along or the app would have lost the ability entirely.
  async function handleDeleteSet(slug: string, title: string) {
    if (!confirm(`Delete "${title}"? This cannot be undone.`)) return;
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push('/login'); return; }
    // Grab the image URLs before the row disappears — afterwards there's no
    // record of what this set was pointing at, and its scans would sit in the
    // bucket (and on the bill) forever.
    const { data: doomed } = await supabase
      .from('sets')
      .select('rows')
      .eq('user_id', user.id)
      .eq('slug', slug)
      .maybeSingle();
    const imageUrls = collectRowImageUrls(
      (doomed?.rows ?? null) as Array<Record<string, unknown>> | null,
    );
    const { error } = await supabase
      .from('sets')
      .delete()
      .eq('user_id', user.id)
      .eq('slug', slug);
    if (error) { alert('Failed to delete: ' + error.message); return; }
    setSets((prev) => prev.filter((s) => s.slug !== slug));
    // Prune after the delete: anything still referenced by another set, a
    // listing, or the profile is left alone.
    await pruneCardImages(supabase, user.id, imageUrls);
  }

  // share_token: null = private, any UUID = publicly viewable at /share/<token>
  // and listed in Community Sets. Mirrors the toggle on the set detail page.
  async function handleToggleShare(slug: string, currentlyShared: boolean) {
    const prevSets = sets;
    const nextToken = currentlyShared ? null : (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    setSets((prev) => prev.map((s) => (s.slug === slug ? { ...s, share_token: nextToken } : s)));
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push('/login'); return; }
    const { error } = await supabase
      .from('sets')
      .update({ share_token: nextToken })
      .eq('user_id', user.id)
      .eq('slug', slug);
    if (error) {
      alert('Failed to update share state: ' + error.message);
      setSets(prevSets);
    }
  }

  async function handlePurposeChange(slug: string, next: Exclude<PurposeFilter, 'all'>) {
    const prevSets = sets;
    setSets((prev) => prev.map((s) => (s.slug === slug ? { ...s, purpose: next } : s)));
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push('/login'); return; }
    const { error } = await supabase
      .from('sets')
      .update({ purpose: next, updated_at: Date.now() })
      .eq('user_id', user.id)
      .eq('slug', slug);
    if (error) {
      alert('Failed to update set category: ' + error.message);
      setSets(prevSets);
    }
  }

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <SCLogo size={80} />
          <p className="eyebrow" style={{ marginTop: 20, color: 'var(--ink-mute)' }}>Loading…</p>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh' }}>
            <TopNav isAdmin={isAdmin} canSell={canSell} wantsToSell={wantsToSell} termsAccepted={termsAccepted} onLogout={handleLogout} />
      <LogoShowcase />
            <Hero userId={userId} avatar={avatar} cover={cover} profile={profile}
        onAvatarChange={setAvatar} onCoverChange={setCover}
        onCoverPositionChange={(x, y, z, f) => setProfile(p => ({ ...p, cover_position_x: x, cover_position_y: y, cover_zoom: z, cover_fit: f }))}
        onToggleShared={async () => {
          if (!userId) return;
          const next = !profile.profile_shared;
          setProfile({ ...profile, profile_shared: next });
          const supabase = createClient();
          await supabase.from('user_profiles').upsert({ user_id: userId, profile_shared: next });
        }} />
      {/* <SubNav active={activeTab} setActive={setActiveTab} /> */}
      <StatsStrip stats={[
        { label: 'Cards owned', value: (sets.reduce((n, s) => n + (s.owned_count || 0), 0) + itemTotals.cards).toLocaleString() || '—', sub: `${sets.length} ${sets.length === 1 ? 'set' : 'sets'}${itemTotals.cards > 0 ? ` + ${itemTotals.cards.toLocaleString()} singles/items` : ''}` },
        { label: 'Sets tracked', value: sets.length.toString() || '—', sub: 'in progress' },
        { label: 'Want list', value: sets.reduce((n, s) => n + Math.max(0, (s.row_count || 0) - (s.owned_count || 0)), 0).toLocaleString() || '—', sub: 'chasing', onClick: () => setShowWantList(true) },
        {
          label: 'Est. value',
          value: profile.value_private
            ? '🔒 Private'
                        : '$' + Math.round((sets.reduce((n, s) => n + (s.total_value || 0), 0) + itemTotals.value) / 1000) + 'k',
          sub: profile.value_private ? 'click to reveal' : 'book price · click to hide',
          link: { label: '📈 Value tracker →', href: '/collection-value' },
          onClick: async () => {
            const next = !profile.value_private;
            setProfile({ ...profile, value_private: next });
            if (userId) {
              const supabase = createClient();
              await supabase.from('user_profiles').upsert({ user_id: userId, value_private: next });
            }
          },
        },
      ]} />
      {showWantList && <WantListModal onClose={() => setShowWantList(false)} />}
      <div style={{ padding: '0 16px' }}><NewOffersAlert /></div>
      {/* Single column: the right-hand rail is gone, so every section runs the
          full width of the page. See app/home/Saved/page.tsx for the rail. */}
      <div className="home-grid">
        <main style={{ minWidth: 0 }}>
          <FeedSection />
          <SetsInProgress
            sets={sets}
            onDelete={handleDeleteSet}
            onPurposeChange={handlePurposeChange}
            onToggleShare={handleToggleShare}
          />
          <FavoritesShowcase userId={userId} />
        </main>
      </div>
    </div>
  );
}
