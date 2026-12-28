import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  InvoiceExtractedFields,
  InvoiceLineItem,
  InvoiceSignatureDetails,
  OcrBoundingBox,
} from '@verune/contracts';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Maximize2,
  RotateCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { formatVnd } from '../../lib/format';
import { Badge, Button, CopyButton, Dialog } from '../ui';
import {
  SCAN_FIELD_LABEL_MAP,
  SCAN_TONE_COLORS,
  selectDisplayBoxes,
  transformNormalizedBox,
  type ScanFieldTone,
} from './scanFieldConfig';

export interface DocumentScanViewerProps {
  filename: string;
  mimeType: string;
  /** Optional direct URL for download link / image src */
  fileUrl?: string;
  /** Optional pre-fetched buffer loader (used for authenticated PDF canvas rendering) */
  loadArrayBuffer?: () => Promise<ArrayBuffer>;
  /** Optional pre-fetched XML text loader (used for Decree 123 raw XML mode) */
  loadText?: () => Promise<string>;
  /** Direct local File blob URL (for #demo ephemeral drag-and-drop previews) */
  localFile?: File | null;
  /** Extracted metadata for structured Decree 123 XML view */
  extractedFields?: Partial<InvoiceExtractedFields> | null;
  templateCode?: string | null;
  taxAuthorityCode?: string | null;
  sellerBankAccount?: string | null;
  sellerBankName?: string | null;
  vendorName?: string;
  organizationName?: string;
  hasDigitalSignature?: boolean | null;
  signatureValid?: boolean | null;
  signatureDetails?: InvoiceSignatureDetails | null;
  lineItems?: InvoiceLineItem[];
  boundingBoxes?: OcrBoundingBox[];
  fieldConfidences?: Record<string, number>;
  /** Optional per-field tone lookup (mismatch / lowConf / edited / ok) */
  fieldTones?: Record<string, ScanFieldTone>;
  /** Interactive 2-way highlight props */
  activeField?: string | null;
  pinnedField?: string | null;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  showOverlays?: boolean;
  onToggleOverlays?: () => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
  onViewportChange?: () => void;
  scanNonce?: number;
  darkSurface?: boolean;
}

function prettyFormatXml(xml: string): string {
  const normalized = xml.replace(/>\s*</g, '>\n<').trim();
  let indent = 0;
  return normalized
    .split('\n')
    .map(rawLine => {
      const line = rawLine.trim();
      if (/^<\/[^>]+>/.test(line)) indent = Math.max(0, indent - 1);
      const padded = `${'  '.repeat(indent)}${line}`;
      if (/^<[^!?/][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) {
        indent += 1;
      }
      return padded;
    })
    .join('\n');
}

function LaserSweepOverlay({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-[inherit]"
    >
      <div className="scan-laser-sweep absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-transparent via-[#2ec4d6]/30 to-[#2ec4d6]/75 shadow-[0_3px_18px_rgba(46,196,214,0.65)]" />
    </div>
  );
}

function BoundingBoxLayer({
  boxes,
  rotation,
  activeField,
  fieldTones,
  showOverlays,
  onHoverField,
  onSelectField,
  registerDocAnchor,
}: {
  boxes: OcrBoundingBox[];
  rotation: number;
  activeField: string | null;
  fieldTones?: Record<string, ScanFieldTone>;
  showOverlays: boolean;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
}) {
  const { locale } = useI18n();
  if (!showOverlays || boxes.length === 0) return null;

  const hasFocus = Boolean(activeField);

  return (
    <div className="pointer-events-none absolute inset-0 z-10" data-testid="scan-bbox-layer">
      {boxes.map(box => {
        const meta = SCAN_FIELD_LABEL_MAP.get(box.fieldKey);
        const tone: ScanFieldTone = fieldTones?.[box.fieldKey] ?? (box.needsReview ? 'lowConf' : 'ok');
        const palette = SCAN_TONE_COLORS[tone];
        const isActive = activeField === box.fieldKey;
        const pos = transformNormalizedBox(box.bbox, rotation);
        const label = meta ? (locale === 'en' ? meta.labelEn : meta.labelVi) : box.fieldKey;
        const pct = Math.round(box.confidence * 100);

        return (
          <button
            key={`${box.page}-${box.fieldKey}-${box.id}`}
            ref={el => registerDocAnchor?.(box.fieldKey, el)}
            type="button"
            data-testid={`scan-box-${box.fieldKey}`}
            aria-label={`${label} · OCR ${pct}%`}
            onMouseEnter={() => onHoverField?.(box.fieldKey)}
            onMouseLeave={() => onHoverField?.(null)}
            onFocus={() => onHoverField?.(box.fieldKey)}
            onBlur={() => onHoverField?.(null)}
            onClick={e => {
              e.stopPropagation();
              onSelectField?.(box.fieldKey);
            }}
            style={{
              left: `${pos.leftPct}%`,
              top: `${pos.topPct}%`,
              width: `${pos.widthPct}%`,
              height: `${pos.heightPct}%`,
            }}
            className={cn(
              'pointer-events-auto absolute cursor-pointer rounded-[4px] border-[1.5px] p-0 transition-[opacity,transform,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2ec4d6]',
              palette.ring,
              isActive
                ? 'z-20 scale-[1.03] opacity-100 shadow-[0_0_0_2px_rgba(46,196,214,0.35)]'
                : hasFocus
                  ? 'opacity-25 hover:opacity-90'
                  : 'opacity-80 hover:opacity-100',
            )}
          >
            {isActive && (
              <span
                className={cn(
                  'pointer-events-none absolute -top-6 left-0 z-30 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap shadow-md',
                  palette.pillBg,
                )}
              >
                <span>{label}</span>
                <span className="opacity-80">· {pct}%</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function PdfScanViewer({
  filename,
  fileUrl,
  loadArrayBuffer,
  localFile,
  boundingBoxes,
  fieldTones,
  activeField,
  onHoverField,
  onSelectField,
  showOverlays,
  onToggleOverlays,
  registerDocAnchor,
  onViewportChange,
  scanNonce,
  darkSurface = false,
}: DocumentScanViewerProps) {
  const { bi } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const toolbarClass = darkSurface
    ? 'border-white/15 bg-white/[0.06] text-[#d7edf0]'
    : 'border-border bg-muted/40 text-foreground';
  const ghostBtnClass = darkSurface
    ? 'text-[#d7edf0] hover:bg-white/12 hover:text-white disabled:text-[#6e8c92]'
    : '';
  const overlayBtnClass = darkSurface
    ? showOverlays
      ? 'border border-[#2ec4d6]/55 bg-[#2ec4d6]/20 text-[#9ceef7] hover:bg-[#2ec4d6]/30'
      : 'text-[#d7edf0] hover:bg-white/12 hover:text-white'
    : '';
  const stageShellClass = darkSurface
    ? 'border-white/12 bg-[#040f12]'
    : 'border-border bg-muted/35';
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(1);
  const [scale, setScale] = useState(1.05);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stageSize, setStageSize] = useState<{ w: number; h: number } | null>(null);
  const [sweepKey, setSweepKey] = useState(0);
  const pdfDocRef = useRef<{
    numPages: number;
    getPage: (n: number) => Promise<{
      getViewport: (opts: { scale: number; rotation?: number }) => { width: number; height: number };
      render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => {
        promise: Promise<void>;
        cancel?: () => void;
      };
    }>;
    destroy?: () => Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (scanNonce && scanNonce > 0) setSweepKey(k => k + 1);
  }, [scanNonce]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setPageNum(1);
    setRotation(0);

    async function loadPdf() {
      try {
        const bufferPromise = localFile
          ? localFile.arrayBuffer()
          : loadArrayBuffer
            ? loadArrayBuffer()
            : fileUrl
              ? fetch(fileUrl, { credentials: 'include' }).then(r => {
                  if (!r.ok) throw new Error(`HTTP ${r.status}`);
                  return r.arrayBuffer();
                })
              : Promise.reject(new Error('No PDF source'));
        const [pdfjs, buffer] = await Promise.all([import('pdfjs-dist'), bufferPromise]);
        if (cancelled) return;
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url,
          ).toString();
        }
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        pdfDocRef.current = {
          numPages: doc.numPages,
          getPage: pageNumber =>
            doc.getPage(pageNumber) as unknown as Promise<{
              getViewport: (opts: { scale: number; rotation?: number }) => { width: number; height: number };
              render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => {
                promise: Promise<void>;
                cancel?: () => void;
              };
            }>,
          destroy: () => loadingTask.destroy(),
        };
        setNumPages(doc.numPages);
        setLoading(false);
        setSweepKey(k => k + 1);
      } catch {
        if (!cancelled) {
          setError(
            bi(
              'Không thể hiển thị PDF trực tiếp — hãy tải xuống để xem.',
              'Unable to render PDF inline — download to view.',
            ),
          );
          setLoading(false);
        }
      }
    }

    void loadPdf();
    return () => {
      cancelled = true;
      void pdfDocRef.current?.destroy?.();
      pdfDocRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileUrl, localFile, filename]);

  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || loading || error) return;

    let cancelled = false;
    let renderTask: { promise: Promise<void>; cancel?: () => void } | null = null;

    async function renderPage() {
      try {
        const page = await doc!.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale, rotation });
        const ctx = canvas!.getContext('2d');
        if (!ctx) return;
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        canvas!.width = Math.floor(viewport.width * dpr);
        canvas!.height = Math.floor(viewport.height * dpr);
        canvas!.style.width = `${Math.floor(viewport.width)}px`;
        canvas!.style.height = `${Math.floor(viewport.height)}px`;
        setStageSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
        if (!cancelled) onViewportChange?.();
      } catch {
        // Ignore cancelled render task errors.
      }
    }

    void renderPage();
    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, loading, pageNum, rotation, scale]);

  const pageBoxes = useMemo(
    () => selectDisplayBoxes(boundingBoxes, pageNum),
    [boundingBoxes, pageNum],
  );

  return (
    <div className="flex flex-col gap-2.5" data-testid="pdfjs-viewer">
      <div className={cn('flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs', toolbarClass)}>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pageNum <= 1 || loading}
            onClick={() => setPageNum(p => Math.max(1, p - 1))}
            aria-label={bi('Trang trước', 'Previous page')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </Button>
          <span className={cn('px-1.5 font-mono text-[12px] tabular-nums', darkSurface ? 'text-[#e6f4f7]' : 'text-foreground')}>
            {pageNum} / {numPages}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pageNum >= numPages || loading}
            onClick={() => setPageNum(p => Math.min(numPages, p + 1))}
            aria-label={bi('Trang sau', 'Next page')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {onToggleOverlays && (
            <Button
              type="button"
              variant={darkSurface ? 'ghost' : showOverlays ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onToggleOverlays}
              data-testid="toggle-scan-overlays"
              className={cn('h-7 gap-1 px-2 text-[11.5px]', overlayBtnClass)}
            >
              {showOverlays ? <Eye className="size-3.5" aria-hidden="true" /> : <EyeOff className="size-3.5" aria-hidden="true" />}
              <span>{bi('Hiện vùng quét', 'Scan boxes')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSweepKey(k => k + 1)}
            aria-label={bi('Quét lại hiệu ứng laser', 'Replay scan sweep')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <ScanLine className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setScale(s => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
            aria-label={bi('Thu nhỏ', 'Zoom out')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <ZoomOut className="size-3.5" aria-hidden="true" />
          </Button>
          <span className={cn('min-w-[42px] text-center font-mono text-[12px] tabular-nums', darkSurface ? 'text-[#c4dce0]' : 'text-muted-foreground')}>
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setScale(s => Math.min(2.0, Number((s + 0.15).toFixed(2))))}
            aria-label={bi('Phóng to', 'Zoom in')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <ZoomIn className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setRotation(r => (r + 90) % 360)}
            aria-label={bi('Xoay 90°', 'Rotate 90°')}
            className={cn('h-7 px-2', ghostBtnClass)}
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {error ? (
        <div className="flex h-[360px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
          <FileText className="size-8 text-primary" aria-hidden="true" />
          <p className="m-0">{error}</p>
          {fileUrl && (
            <a
              href={fileUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 font-medium text-foreground hover:bg-muted"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span>{filename}</span>
            </a>
          )}
        </div>
      ) : (
        <div
          className={cn('relative flex max-h-[540px] min-h-[380px] items-start justify-center overflow-auto rounded-lg border p-3', stageShellClass)}
          onScroll={() => onViewportChange?.()}
        >
          {loading && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/65 backdrop-blur-[1px]">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
                <span>{bi('Đang kết xuất PDF…', 'Rendering PDF…')}</span>
              </span>
            </div>
          )}
          <div
            className="relative inline-block overflow-hidden rounded shadow-sm"
            style={stageSize ? { width: stageSize.w, height: stageSize.h } : undefined}
          >
            <canvas ref={canvasRef} className="block max-w-none bg-white" />
            <BoundingBoxLayer
              boxes={pageBoxes}
              rotation={rotation}
              activeField={activeField ?? null}
              fieldTones={fieldTones}
              showOverlays={showOverlays ?? true}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
            />
            {sweepKey > 0 && <LaserSweepOverlay key={sweepKey} active />}
          </div>
        </div>
      )}
    </div>
  );
}

function ImageScanViewer({
  filename,
  fileUrl,
  localFile,
  boundingBoxes,
  fieldTones,
  activeField,
  onHoverField,
  onSelectField,
  showOverlays,
  onToggleOverlays,
  registerDocAnchor,
  onViewportChange,
  scanNonce,
  darkSurface = false,
}: DocumentScanViewerProps) {
  const { bi } = useI18n();
  const [zoom, setZoom] = useState(1);
  const imgToolbarClass = darkSurface
    ? 'border-white/15 bg-white/[0.06] text-[#d7edf0]'
    : 'border-border bg-muted/40 text-foreground';
  const imgGhostBtnClass = darkSurface
    ? 'text-[#d7edf0] hover:bg-white/12 hover:text-white'
    : '';
  const imgOverlayBtnClass = darkSurface
    ? showOverlays
      ? 'border border-[#2ec4d6]/55 bg-[#2ec4d6]/20 text-[#9ceef7] hover:bg-[#2ec4d6]/30'
      : 'text-[#d7edf0] hover:bg-white/12 hover:text-white'
    : '';
  const [rotation, setRotation] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [sweepKey, setSweepKey] = useState(0);

  useEffect(() => {
    if (!localFile) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(localFile);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [localFile]);

  useEffect(() => {
    if (scanNonce && scanNonce > 0) setSweepKey(k => k + 1);
  }, [scanNonce]);

  const resolvedSrc = objectUrl ?? fileUrl ?? '';
  const pageBoxes = useMemo(() => selectDisplayBoxes(boundingBoxes, 1), [boundingBoxes]);

  useEffect(() => {
    const id = window.setTimeout(() => onViewportChange?.(), 160);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, rotation]);

  return (
    <div className="flex flex-col gap-2.5" data-testid="image-zoom-viewer">
      <div className={cn('flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs', imgToolbarClass)}>
        <span className={cn('font-mono text-[12px]', darkSurface ? 'text-[#c4dce0]' : 'text-muted-foreground')}>{Math.round(zoom * 100)}%</span>
        <div className="flex items-center gap-1">
          {onToggleOverlays && (
            <Button
              type="button"
              variant={darkSurface ? 'ghost' : showOverlays ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onToggleOverlays}
              data-testid="toggle-scan-overlays"
              className={cn('h-7 gap-1 px-2 text-[11.5px]', imgOverlayBtnClass)}
            >
              {showOverlays ? <Eye className="size-3.5" aria-hidden="true" /> : <EyeOff className="size-3.5" aria-hidden="true" />}
              <span>{bi('Hiện vùng quét', 'Scan boxes')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSweepKey(k => k + 1)}
            aria-label={bi('Quét lại hiệu ứng laser', 'Replay scan sweep')}
            className={cn('h-7 px-2', imgGhostBtnClass)}
          >
            <ScanLine className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setZoom(z => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            aria-label={bi('Thu nhỏ', 'Zoom out')}
            className={cn('h-7 px-2', imgGhostBtnClass)}
          >
            <ZoomOut className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setZoom(z => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
            aria-label={bi('Phóng to', 'Zoom in')}
            className={cn('h-7 px-2', imgGhostBtnClass)}
          >
            <ZoomIn className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setRotation(r => (r + 90) % 360)}
            aria-label={bi('Xoay 90°', 'Rotate 90°')}
            className={cn('h-7 px-2', imgGhostBtnClass)}
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setLightboxOpen(true)}
            aria-label={bi('Xem toàn màn hình', 'Fullscreen lightbox')}
            className={cn('h-7 px-2', imgGhostBtnClass)}
          >
            <Maximize2 className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div
        className={cn('flex max-h-[520px] min-h-[340px] items-center justify-center overflow-auto rounded-lg border p-3', darkSurface ? 'border-white/12 bg-[#040f12]' : 'border-border bg-muted/30')}
        onScroll={() => onViewportChange?.()}
      >
        {/* Single shared transform wrapper keeps image & overlay bounding boxes pixel-locked */}
        <div
          className="relative inline-block overflow-hidden rounded"
          style={{
            transform: `scale(${zoom}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
            transition: 'transform 150ms ease-out',
          }}
        >
          <img
            src={resolvedSrc}
            alt={filename}
            onLoad={() => {
              setSweepKey(k => k + 1);
              onViewportChange?.();
            }}
            className="block max-h-[460px] max-w-full cursor-zoom-in rounded object-contain"
            onClick={() => setLightboxOpen(true)}
          />
          <BoundingBoxLayer
            boxes={pageBoxes}
            rotation={0}
            activeField={activeField ?? null}
            fieldTones={fieldTones}
            showOverlays={showOverlays ?? true}
            onHoverField={onHoverField}
            onSelectField={onSelectField}
            registerDocAnchor={registerDocAnchor}
          />
          {sweepKey > 0 && <LaserSweepOverlay key={sweepKey} active />}
        </div>
      </div>

      {lightboxOpen && (
        <Dialog title={filename} onClose={() => setLightboxOpen(false)} contentClassName="max-w-5xl">
          <div className="flex max-h-[75vh] items-center justify-center overflow-auto rounded-xl border border-border bg-muted/20 p-3">
            <img
              src={resolvedSrc}
              alt={filename}
              style={{ transform: `rotate(${rotation}deg)` }}
              className="max-h-[70vh] max-w-full object-contain"
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}

function XmlScanAnchor({
  fieldKey,
  value,
  tone = 'ok',
  activeField,
  onHoverField,
  onSelectField,
  registerDocAnchor,
  className,
}: {
  fieldKey: string;
  value: string;
  tone?: ScanFieldTone;
  activeField?: string | null;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
  className?: string;
}) {
  const isActive = activeField === fieldKey;
  const palette = SCAN_TONE_COLORS[tone];
  return (
    <button
      ref={el => registerDocAnchor?.(fieldKey, el)}
      type="button"
      data-scan-field={fieldKey}
      onMouseEnter={() => onHoverField?.(fieldKey)}
      onMouseLeave={() => onHoverField?.(null)}
      onFocus={() => onHoverField?.(fieldKey)}
      onBlur={() => onHoverField?.(null)}
      onClick={() => onSelectField?.(fieldKey)}
      className={cn(
        'inline-flex cursor-pointer items-center rounded border px-1.5 py-0.5 font-mono transition-colors',
        isActive ? palette.ring : 'border-transparent bg-primary/8 hover:border-primary/45',
        className,
      )}
    >
      {value || '—'}
    </button>
  );
}

function XmlScanViewer({
  loadText,
  localFile,
  fileUrl,
  extractedFields,
  templateCode,
  taxAuthorityCode,
  sellerBankAccount,
  sellerBankName,
  vendorName,
  organizationName = '—',
  hasDigitalSignature,
  signatureValid,
  signatureDetails,
  lineItems = [],
  fieldTones,
  activeField,
  onHoverField,
  onSelectField,
  registerDocAnchor,
  onViewportChange,
  scanNonce,
  darkSurface = false,
}: DocumentScanViewerProps) {
  const { locale, bi } = useI18n();
  const [mode, setMode] = useState<'formatted' | 'raw'>('formatted');
  const [rawXml, setRawXml] = useState<string | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);
  const [sweepKey, setSweepKey] = useState(0);

  useEffect(() => {
    if (scanNonce && scanNonce > 0) setSweepKey(k => k + 1);
  }, [scanNonce]);

  const loadRawXml = async () => {
    setMode('raw');
    if (rawXml !== null) return;
    setLoadingRaw(true);
    try {
      let txt = '';
      if (localFile) txt = await localFile.text();
      else if (loadText) txt = await loadText();
      else if (fileUrl) txt = await fetch(fileUrl, { credentials: 'include' }).then(r => r.text());
      setRawXml(prettyFormatXml(txt));
    } catch {
      setRawXml(bi('Không thể tải nội dung XML gốc.', 'Unable to load raw XML content.'));
    } finally {
      setLoadingRaw(false);
    }
  };

  const ext = extractedFields ?? {};
  const sig = signatureDetails;

  return (
    <div className="flex flex-col gap-3" data-testid="decree123-xml-viewer">
      <div className={cn('flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs', darkSurface ? 'border-white/15 bg-white/[0.06] text-[#d7edf0]' : 'border-border bg-muted/40')}>
        <div className={cn('inline-flex rounded-md border p-0.5', darkSurface ? 'border-white/15 bg-[#061417]' : 'border-border bg-background')}>
          <button
            type="button"
            onClick={() => setMode('formatted')}
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
              mode === 'formatted'
                ? 'bg-primary text-primary-foreground'
                : darkSurface
                  ? 'text-[#b5d0d5] hover:text-white'
                  : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <FileText className="size-3" aria-hidden="true" />
            <span>{bi('Bản hiển thị NĐ123', 'Decree 123 View')}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadRawXml()}
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
              mode === 'raw'
                ? 'bg-primary text-primary-foreground'
                : darkSurface
                  ? 'text-[#b5d0d5] hover:text-white'
                  : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Code2 className="size-3" aria-hidden="true" />
            <span>{bi('XML gốc', 'Raw XML')}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {templateCode && (
            <Badge variant="outline" className={cn('font-mono text-[11px]', darkSurface && 'border-white/25 text-[#d7edf0]')}>
              {bi('Mẫu', 'Form')} {templateCode}
            </Badge>
          )}
          {taxAuthorityCode && (
            <Badge variant="success" className="font-mono text-[11px]">
              MCCQT: {taxAuthorityCode.slice(0, 18)}
              {taxAuthorityCode.length > 18 ? '…' : ''}
            </Badge>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSweepKey(k => k + 1)}
            aria-label={bi('Quét lại hiệu ứng laser', 'Replay scan sweep')}
            className={cn('h-7 px-2', darkSurface && 'text-[#d7edf0] hover:bg-white/12 hover:text-white')}
          >
            <ScanLine className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {mode === 'raw' ? (
        <div className="relative rounded-xl border border-border bg-[#08171b] p-3 text-[#d7edf0]">
          {rawXml && (
            <div className="absolute top-2.5 right-2.5">
              <CopyButton value={rawXml} label={bi('Sao chép XML', 'Copy XML')} compact />
            </div>
          )}
          {loadingRaw ? (
            <div className="flex h-64 items-center justify-center gap-2 text-xs text-[#9cbac1]">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>{bi('Đang tải tệp XML…', 'Loading XML source…')}</span>
            </div>
          ) : (
            <pre className="m-0 max-h-[460px] overflow-auto font-mono text-[11.5px] leading-relaxed whitespace-pre">
              {rawXml}
            </pre>
          )}
        </div>
      ) : (
        <div
          className="relative space-y-4 overflow-hidden rounded-xl border border-border bg-background p-4 text-xs shadow-xs"
          onScroll={() => onViewportChange?.()}
        >
          {sweepKey > 0 && <LaserSweepOverlay key={sweepKey} active />}
          {/* Official Decree 123 Header */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
            <div>
              <div className="text-[11px] font-semibold tracking-wider text-primary uppercase">
                {templateCode === '2'
                  ? bi('HÓA ĐƠN BÁN HÀNG (MẪU 2)', 'SALES INVOICE (FORM 2)')
                  : bi('HÓA ĐƠN GIÁ TRỊ GIA TĂNG (NĐ123)', 'VALUE ADDED TAX INVOICE (DECREE 123)')}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
                <span className="text-muted-foreground">{bi('Ký hiệu:', 'Series:')}</span>
                <XmlScanAnchor
                  fieldKey="invoiceSeries"
                  value={ext.invoiceSeries || '—'}
                  tone={fieldTones?.invoiceSeries}
                  activeField={activeField}
                  onHoverField={onHoverField}
                  onSelectField={onSelectField}
                  registerDocAnchor={registerDocAnchor}
                  className="font-semibold text-foreground"
                />
                <span className="text-muted-foreground">· {bi('Số:', 'No.:')}</span>
                <XmlScanAnchor
                  fieldKey="invoiceNumber"
                  value={ext.invoiceNumber || '—'}
                  tone={fieldTones?.invoiceNumber}
                  activeField={activeField}
                  onHoverField={onHoverField}
                  onSelectField={onSelectField}
                  registerDocAnchor={registerDocAnchor}
                  className="font-semibold text-foreground"
                />
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                <span>{bi('Ngày lập:', 'Issue Date:')}</span>
                <XmlScanAnchor
                  fieldKey="issueDate"
                  value={ext.issueDate || '—'}
                  tone={fieldTones?.issueDate}
                  activeField={activeField}
                  onHoverField={onHoverField}
                  onSelectField={onSelectField}
                  registerDocAnchor={registerDocAnchor}
                  className="text-foreground"
                />
              </div>
            </div>
            <div className="text-right">
              {hasDigitalSignature ? (
                <Badge variant={signatureValid ? 'success' : 'chestnut'}>
                  <ShieldCheck className="size-3" aria-hidden="true" />
                  <span>
                    {signatureValid
                      ? bi('Chữ ký số hợp lệ', 'Signed XML')
                      : bi('Có thẻ chữ ký số', 'Signature Present')}
                  </span>
                </Badge>
              ) : (
                <Badge variant="destructive">
                  <ShieldAlert className="size-3" aria-hidden="true" />
                  <span>{bi('Thiếu chữ ký số', 'Unsigned XML')}</span>
                </Badge>
              )}
            </div>
          </div>

          {/* Seller / Buyer Grid */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-border/75 bg-muted/25 p-2.5">
              <div className="text-[11px] font-semibold text-muted-foreground uppercase">
                {bi('Đơn vị bán hàng (NBan)', 'Seller (NBan)')}
              </div>
              <div className="mt-1 font-semibold text-foreground">{vendorName || '—'}</div>
              <div className="mt-1 flex items-center gap-1 text-[11.5px] text-muted-foreground">
                <span>MST:</span>
                <XmlScanAnchor
                  fieldKey="sellerTaxCode"
                  value={ext.sellerTaxCode || '—'}
                  tone={fieldTones?.sellerTaxCode}
                  activeField={activeField}
                  onHoverField={onHoverField}
                  onSelectField={onSelectField}
                  registerDocAnchor={registerDocAnchor}
                  className="text-foreground"
                />
              </div>
              {sellerBankAccount && (
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                  STK: {sellerBankAccount}
                  {sellerBankName ? ` · ${sellerBankName}` : ''}
                </div>
              )}
            </div>
            <div className="rounded-lg border border-border/75 bg-muted/25 p-2.5">
              <div className="text-[11px] font-semibold text-muted-foreground uppercase">
                {bi('Đơn vị mua hàng (NMua)', 'Buyer (NMua)')}
              </div>
              <div className="mt-1 font-semibold text-foreground">{organizationName}</div>
              <div className="mt-1 flex items-center gap-1 text-[11.5px] text-muted-foreground">
                <span>MST:</span>
                <XmlScanAnchor
                  fieldKey="buyerTaxCode"
                  value={ext.buyerTaxCode || '—'}
                  tone={fieldTones?.buyerTaxCode}
                  activeField={activeField}
                  onHoverField={onHoverField}
                  onSelectField={onSelectField}
                  registerDocAnchor={registerDocAnchor}
                  className="text-foreground"
                />
              </div>
              {taxAuthorityCode && (
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                  MCCQT: <span className="text-foreground">{taxAuthorityCode}</span>
                </div>
              )}
            </div>
          </div>

          {/* Line Items */}
          {lineItems.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <th className="px-2.5 py-2 font-medium">#</th>
                    <th className="px-2.5 py-2 font-medium">{bi('Hàng hóa / Dịch vụ', 'Item Description')}</th>
                    <th className="px-2.5 py-2 text-right font-medium">{bi('SL', 'Qty')}</th>
                    <th className="px-2.5 py-2 text-right font-medium">{bi('Đơn giá', 'Unit Price')}</th>
                    <th className="px-2.5 py-2 text-right font-medium">VAT</th>
                    <th className="px-2.5 py-2 text-right font-medium">{bi('Thành tiền', 'Line Total')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {lineItems.map(item => (
                    <tr key={item.lineNo}>
                      <td className="px-2.5 py-2 font-mono text-muted-foreground">{item.lineNo}</td>
                      <td className="px-2.5 py-2">
                        <div className="font-medium text-foreground">{item.description}</div>
                        {item.sku && <div className="font-mono text-[10.5px] text-muted-foreground">{item.sku}</div>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums">
                        {item.quantity} {item.unit}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums">
                        {formatVnd(item.unitPriceVnd, locale)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums text-muted-foreground">
                        {item.vatRate}%
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono font-semibold tabular-nums">
                        {formatVnd(item.lineTotalVnd, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Totals Summary with clickable 2-way anchors */}
          <div className="flex flex-col items-end gap-1.5 border-t border-border pt-3 text-[12.5px] tabular-nums">
            <div className="flex w-full max-w-[290px] items-center justify-between text-muted-foreground">
              <span>{bi('Cộng tiền hàng:', 'Subtotal:')}</span>
              <XmlScanAnchor
                fieldKey="subtotalVnd"
                value={formatVnd(ext.subtotalVnd ?? 0, locale)}
                tone={fieldTones?.subtotalVnd}
                activeField={activeField}
                onHoverField={onHoverField}
                onSelectField={onSelectField}
                registerDocAnchor={registerDocAnchor}
                className="text-foreground"
              />
            </div>
            <div className="flex w-full max-w-[290px] items-center justify-between text-muted-foreground">
              <span>{bi('Tiền thuế GTGT:', 'VAT Amount:')}</span>
              <XmlScanAnchor
                fieldKey="vatAmountVnd"
                value={formatVnd(ext.vatAmountVnd ?? 0, locale)}
                tone={fieldTones?.vatAmountVnd}
                activeField={activeField}
                onHoverField={onHoverField}
                onSelectField={onSelectField}
                registerDocAnchor={registerDocAnchor}
                className="text-foreground"
              />
            </div>
            <div className="flex w-full max-w-[290px] items-center justify-between border-t border-border pt-1.5 text-[13.5px] font-bold text-primary">
              <span>{bi('Tổng thanh toán:', 'Grand Total:')}</span>
              <XmlScanAnchor
                fieldKey="totalVnd"
                value={formatVnd(ext.totalVnd ?? 0, locale)}
                tone={fieldTones?.totalVnd}
                activeField={activeField}
                onHoverField={onHoverField}
                onSelectField={onSelectField}
                registerDocAnchor={registerDocAnchor}
                className="font-bold text-primary"
              />
            </div>
          </div>

          {sig && (sig.sellerSigned || sig.cqtSigned || sig.subject) && (
            <div className="rounded-lg border border-emerald/25 bg-emerald-soft/35 px-3 py-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                <CheckCircle2 className="size-3.5 text-emerald" aria-hidden="true" />
                <span>{bi('Chi tiết chữ ký số XMLDSig', 'XMLDSig Signature Details')}</span>
                {sig.sellerSigned && <Badge variant="success">NBan</Badge>}
                {sig.cqtSigned && <Badge variant="success">CQT</Badge>}
              </div>
              {sig.subject && (
                <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={sig.subject}>
                  {sig.subject}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DocumentScanViewer(props: DocumentScanViewerProps) {
  const { bi } = useI18n();
  const mime = props.mimeType.toLowerCase();
  const lowerName = props.filename.toLowerCase();

  if (mime.includes('xml') || lowerName.endsWith('.xml')) {
    return <XmlScanViewer {...props} />;
  }
  if (mime.includes('pdf') || lowerName.endsWith('.pdf')) {
    return <PdfScanViewer {...props} />;
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lowerName)) {
    return <ImageScanViewer {...props} />;
  }

  return (
    <div className="flex h-[320px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
      <FileText className="size-8 text-primary" aria-hidden="true" />
      <p className="m-0">{props.filename}</p>
      {props.fileUrl && (
        <a
          href={props.fileUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 font-medium text-foreground hover:bg-muted"
        >
          <Download className="size-3.5" aria-hidden="true" />
          <span>{bi('Tải xuống chứng từ', 'Download document')}</span>
        </a>
      )}
    </div>
  );
}
