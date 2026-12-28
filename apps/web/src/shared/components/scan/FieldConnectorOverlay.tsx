import { useEffect, useState, type RefObject } from 'react';
import { SCAN_TONE_COLORS, type ScanFieldTone } from './scanFieldConfig';

interface ConnectorGeom {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  pathD: string;
  width: number;
  height: number;
}

export function computeBezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.abs(x2 - x1);
  const cpOffset = Math.max(48, Math.min(150, dx * 0.45));
  const c1x = x2 >= x1 ? x1 + cpOffset : x1 - cpOffset;
  const c2x = x2 >= x1 ? x2 - cpOffset : x2 + cpOffset;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${y1.toFixed(1)}, ${c2x.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function isClippedByScrollAncestor(el: HTMLElement, root: HTMLElement): boolean {
  const elRect = el.getBoundingClientRect();
  if (elRect.width === 0 || elRect.height === 0) return true;
  const cy = elRect.top + elRect.height / 2;
  const cx = elRect.left + elRect.width / 2;
  let parent = el.parentElement;
  while (parent && parent !== root && parent !== document.body) {
    const style = window.getComputedStyle(parent);
    const clipsY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
    const clipsX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
    if (clipsY || clipsX) {
      const pr = parent.getBoundingClientRect();
      if (clipsY && (cy < pr.top + 2 || cy > pr.bottom - 2)) return true;
      if (clipsX && (cx < pr.left + 2 || cx > pr.right - 2)) return true;
    }
    parent = parent.parentElement;
  }
  return false;
}

/**
 * Full-workbench SVG Cubic Bezier connector overlay linking the active document
 * bounding box (or Decree 123 XML field anchor) to the corresponding input/field card.
 * Renders only on desktop (>= 1024px) and hides gracefully when clipped by scroll.
 */
export function FieldConnectorOverlay({
  containerRef,
  activeField,
  tone = 'ok',
  getDocAnchor,
  getFieldAnchor,
  revision = 0,
}: {
  containerRef: RefObject<HTMLElement | null>;
  activeField: string | null;
  tone?: ScanFieldTone;
  getDocAnchor: (fieldKey: string) => HTMLElement | null;
  getFieldAnchor: (fieldKey: string) => HTMLElement | null;
  revision?: number;
}) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : false,
  );
  const [geom, setGeom] = useState<ConnectorGeom | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (!isDesktop || !activeField) {
      setGeom(null);
      return;
    }
    const container = containerRef.current;
    if (!container) {
      setGeom(null);
      return;
    }

    let rafId = 0;
    const measure = () => {
      cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const docEl = getDocAnchor(activeField);
        const fieldEl = getFieldAnchor(activeField);
        if (!docEl || !fieldEl || !container.isConnected) {
          setGeom(null);
          return;
        }
        if (isClippedByScrollAncestor(docEl, container) || isClippedByScrollAncestor(fieldEl, container)) {
          setGeom(null);
          return;
        }
        const cr = container.getBoundingClientRect();
        const dr = docEl.getBoundingClientRect();
        const fr = fieldEl.getBoundingClientRect();
        if (cr.width <= 0 || cr.height <= 0 || dr.width <= 0 || fr.width <= 0) {
          setGeom(null);
          return;
        }
        const x1 = dr.right - cr.left;
        const y1 = dr.top + dr.height / 2 - cr.top;
        const x2 = fr.left - cr.left;
        const y2 = fr.top + fr.height / 2 - cr.top;
        setGeom({
          x1,
          y1,
          x2,
          y2,
          pathD: computeBezierPath(x1, y1, x2, y2),
          width: cr.width,
          height: cr.height,
        });
      });
    };

    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    window.addEventListener('resize', measure, { passive: true });
    window.addEventListener('scroll', measure, { passive: true, capture: true });

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [activeField, containerRef, getDocAnchor, getFieldAnchor, isDesktop, revision]);

  if (!isDesktop || !geom || !activeField) return null;

  const palette = SCAN_TONE_COLORS[tone];

  return (
    <svg
      aria-hidden="true"
      data-testid="field-connector-svg"
      width={geom.width}
      height={geom.height}
      viewBox={`0 0 ${geom.width} ${geom.height}`}
      className="pointer-events-none absolute inset-0 z-20 overflow-visible"
    >
      {/* Soft glow halo */}
      <path
        d={geom.pathD}
        fill="none"
        stroke={palette.stroke}
        strokeOpacity={0.28}
        strokeWidth={6}
        strokeLinecap="round"
      />
      {/* Crisp 2px Bezier connector */}
      <path
        data-testid="field-connector-path"
        d={geom.pathD}
        fill="none"
        stroke={palette.stroke}
        strokeWidth={2}
        strokeLinecap="round"
      />
      {/* Anchor dots */}
      <circle cx={geom.x1} cy={geom.y1} r={4.5} fill={palette.dot} stroke="#04151a" strokeWidth={1.5} />
      <circle cx={geom.x2} cy={geom.y2} r={4.5} fill={palette.dot} stroke="#04151a" strokeWidth={1.5} />
    </svg>
  );
}
