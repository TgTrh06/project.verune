import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { DemoSampleDescriptor } from '@verune/contracts';
import {
  Check,
  CheckSquare,
  Download,
  Eye,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  FolderOpen,
  Loader2,
  Play,
  Search,
  Square,
  X,
} from 'lucide-react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { expensesApi } from '../../shared/api/expenses';
import { ActionMorphPill, type ActionMorphStatus } from '../../shared/components/ui/action-morph-pill';
import { getDemoSampleCopy, useI18n } from '../../shared/i18n';
import { cn } from '../../shared/lib/cn';
import { formatDateVi, formatVnd } from '../../shared/lib/format';
import {
  DIALOG_TRANSITION,
  FOLDER_TAB_SPRING,
  OVERLAY_TRANSITION,
  UI_SPRING,
} from '../../shared/lib/motion';

type FormatFilter = 'all' | 'xml' | 'pdf' | 'png';
type ScenarioFilter = 'all' | 'clean' | 'mismatch' | 'fraud' | 'scan_hard';

const CATEGORY_BADGE: Record<
  DemoSampleDescriptor['category'],
  { labelVi: string; labelEn: string; className: string }
> = {
  clean: {
    labelVi: 'Khớp chuẩn',
    labelEn: 'Clean Match',
    className: 'border-[#6ee7b7]/40 bg-[#0d3526]/90 text-[#b7f7d8]',
  },
  mismatch: {
    labelVi: 'Lệch / B2C',
    labelEn: 'Variance / B2C',
    className: 'border-[#f6c46d]/45 bg-[#3d2b11]/90 text-[#ffe0a6]',
  },
  fraud: {
    labelVi: 'Fraud Shield',
    labelEn: 'Fraud Shield',
    className: 'border-[#ff9da1]/45 bg-[#4d1e25]/92 text-[#ffd0d4]',
  },
};

const DIFFICULTY_META: Record<
  NonNullable<DemoSampleDescriptor['difficulty']>,
  { labelVi: string; labelEn: string; className: string }
> = {
  standard: {
    labelVi: 'Chuẩn',
    labelEn: 'Standard',
    className: 'border-white/20 bg-white/[0.06] text-[#d5e9ed]',
  },
  hard: {
    labelVi: 'Khó',
    labelEn: 'Hard',
    className: 'border-[#f6c46d]/40 bg-[#3a2a12]/80 text-[#ffda94]',
  },
  extreme: {
    labelVi: 'Rất khó',
    labelEn: 'Extreme',
    className: 'border-[#ff9da1]/45 bg-[#4a1c22]/85 text-[#ffc7cc]',
  },
};

function resolveSampleFormat(sample: DemoSampleDescriptor): 'xml' | 'pdf' | 'png' {
  if (sample.format === 'xml' || sample.format === 'pdf' || sample.format === 'png') {
    return sample.format;
  }
  if (sample.mimeType.includes('xml')) return 'xml';
  if (sample.mimeType.includes('pdf')) return 'pdf';
  return 'png';
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function triggerUrlDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function FormatGlyph({ format, className }: { format: 'xml' | 'pdf' | 'png'; className?: string }) {
  if (format === 'xml') return <FileCode2 className={cn('size-4 text-[#7ce4ee]', className)} aria-hidden="true" />;
  if (format === 'png') return <FileImage className={cn('size-4 text-[#f6c46d]', className)} aria-hidden="true" />;
  return <FileText className={cn('size-4 text-[#b8d0f5]', className)} aria-hidden="true" />;
}

function SampleMiniPreview({
  sample,
  title,
}: {
  sample: DemoSampleDescriptor;
  title: string;
}) {
  const { locale, bi } = useI18n();
  const fmt = resolveSampleFormat(sample);
  const diff = DIFFICULTY_META[sample.difficulty ?? 'standard'];

  if (fmt === 'png') {
    return (
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-white/12 bg-[#041013]">
        <img
          src={expensesApi.downloadDemoSampleUrl(sample.id)}
          alt={title}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#041013]/85 to-transparent"
        />
        <span className="absolute bottom-2 right-2 rounded-md border border-white/20 bg-[#051216]/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#f6c46d]">
          PNG
        </span>
      </div>
    );
  }

  const isXml = fmt === 'xml';
  return (
    <div
      className={cn(
        'relative flex aspect-[16/10] w-full flex-col justify-between overflow-hidden rounded-xl border p-3',
        isXml
          ? 'border-[#2ec4d6]/25 bg-gradient-to-br from-[#092028] via-[#071920] to-[#051317]'
          : 'border-[#b8d0f5]/22 bg-gradient-to-br from-[#101f2d] via-[#0a1822] to-[#061219]',
      )}
    >
      <div className="flex items-start justify-between gap-2 pl-7">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide',
            isXml
              ? 'border-[#2ec4d6]/40 bg-[#0e323d]/85 text-[#90ecf5]'
              : 'border-[#b8d0f5]/35 bg-[#192f45]/85 text-[#d4e5ff]',
          )}
        >
          <FormatGlyph format={fmt} className="size-3" />
          <span>{isXml ? 'XML NĐ123' : 'PDF'}</span>
        </span>
        <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px] font-medium', diff.className)}>
          {locale === 'en' ? diff.labelEn : diff.labelVi}
        </span>
      </div>

      {/* Stylized document/code lines */}
      <div className="space-y-1.5 my-1" aria-hidden="true">
        {isXml ? (
          <div className="space-y-1 font-mono text-[9.5px] leading-tight text-[#7eb3be]">
            <div className="truncate">&lt;KHHDon&gt;{sample.invoiceSeries ?? '1C26TMT'}&lt;/KHHDon&gt;</div>
            <div className="truncate">&lt;SHDon&gt;{sample.invoiceNumber ?? '00000001'}&lt;/SHDon&gt;</div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="h-1.5 w-3/4 rounded-full bg-white/18" />
            <div className="h-1.5 w-1/2 rounded-full bg-white/12" />
            <div className="h-1.5 w-2/3 rounded-full bg-white/10" />
          </div>
        )}
      </div>

      <div className="flex items-end justify-between gap-2 border-t border-white/10 pt-1.5">
        <span className="truncate font-mono text-[10.5px] text-[#9ec0c7]">
          #{sample.invoiceNumber ?? '—'}
        </span>
        <span className="shrink-0 font-mono text-[11px] font-semibold text-[#f1f9fa]">
          {sample.expectedTotalVnd ? formatVnd(sample.expectedTotalVnd, locale) : bi('0 ₫', '0 VND')}
        </span>
      </div>
    </div>
  );
}

export interface SampleLibraryModalProps {
  open: boolean;
  samples: DemoSampleDescriptor[];
  activeSampleId?: string | null;
  evaluatingId?: string | null;
  onClose: () => void;
  onEvaluateSample: (sampleId: string) => void;
  onNotice?: (text: string) => void;
  returnFocusRef?: { current: HTMLElement | null };
}

export function SampleLibraryModal({
  open,
  samples,
  activeSampleId,
  evaluatingId,
  onClose,
  onEvaluateSample,
  onNotice,
  returnFocusRef,
}: SampleLibraryModalProps) {
  const prefersReducedMotion = useReducedMotion();
  const { locale, bi } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const lastClickedIndexRef = useRef<number | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const [query, setQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [scenarioFilter, setScenarioFilter] = useState<ScenarioFilter>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [peekSampleId, setPeekSampleId] = useState<string | null>(null);
  const [dockDownloadStatus, setDockDownloadStatus] = useState<ActionMorphStatus>('idle');
  const [allZipBusy, setAllZipBusy] = useState(false);

  const filteredSamples = useMemo(() => {
    const q = query.trim().toLowerCase();
    return samples.filter(sample => {
      const fmt = resolveSampleFormat(sample);
      if (formatFilter !== 'all' && fmt !== formatFilter) return false;
      if (scenarioFilter === 'clean' && sample.category !== 'clean') return false;
      if (scenarioFilter === 'mismatch' && sample.category !== 'mismatch') return false;
      if (scenarioFilter === 'fraud' && sample.category !== 'fraud') return false;
      if (
        scenarioFilter === 'scan_hard' &&
        !(sample.group === 'scan_hard' || sample.difficulty === 'hard' || sample.difficulty === 'extreme')
      ) {
        return false;
      }
      if (!q) return true;
      const copy = getDemoSampleCopy(sample, locale);
      const haystack = [
        copy.title,
        copy.subtitle,
        sample.filename,
        sample.invoiceNumber ?? '',
        sample.invoiceSeries ?? '',
        sample.vendorTaxCode,
        ...(sample.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [samples, query, formatFilter, scenarioFilter, locale]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedSamples = useMemo(
    () => samples.filter(s => selectedSet.has(s.id)),
    [samples, selectedSet],
  );
  const selectedTotalBytes = useMemo(
    () => selectedSamples.reduce((acc, s) => acc + (s.fileSizeBytes ?? 0), 0),
    [selectedSamples],
  );
  const allFilteredSelected =
    filteredSamples.length > 0 && filteredSamples.every(s => selectedSet.has(s.id));

  const peekSample = useMemo(
    () => (peekSampleId ? samples.find(s => s.id === peekSampleId) ?? null : null),
    [peekSampleId, samples],
  );

  // Reset transient timers on unmount
  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    };
  }, []);

  // Lock body scroll & manage focus restoration
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    const previouslyFocused =
      (returnFocusRef?.current as HTMLElement | null) ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      searchRef.current?.focus();
    }, 30);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, [open, returnFocusRef]);

  // Keyboard shortcuts: Esc (peek -> modal), Ctrl/Cmd+A (select all filtered), Tab focus trap
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (peekSampleId) {
          setPeekSampleId(null);
        } else {
          onClose();
        }
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        const tag = (event.target as HTMLElement | null)?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        event.preventDefault();
        setSelectedIds(filteredSamples.map(s => s.id));
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter(el => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, peekSampleId, onClose, filteredSamples]);

  const scheduleDockReset = useCallback((ms: number) => {
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setDockDownloadStatus('idle'), ms);
  }, []);

  const handleCardToggle = useCallback(
    (sampleId: string, index: number, shiftKey: boolean) => {
      setSelectedIds(prev => {
        if (shiftKey && lastClickedIndexRef.current !== null) {
          const start = Math.min(lastClickedIndexRef.current, index);
          const end = Math.max(lastClickedIndexRef.current, index);
          const rangeIds = filteredSamples.slice(start, end + 1).map(s => s.id);
          return Array.from(new Set([...prev, ...rangeIds]));
        }
        return prev.includes(sampleId) ? prev.filter(id => id !== sampleId) : [...prev, sampleId];
      });
      lastClickedIndexRef.current = index;
    },
    [filteredSamples],
  );

  const handleToggleSelectAll = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredSamples.map(s => s.id));
      setSelectedIds(prev => prev.filter(id => !filteredSet.has(id)));
    } else {
      setSelectedIds(prev => Array.from(new Set([...prev, ...filteredSamples.map(s => s.id)])));
    }
  };

  const handleDownloadSingle = (sample: DemoSampleDescriptor) => {
    triggerUrlDownload(expensesApi.downloadDemoSampleUrl(sample.id), sample.filename);
    onNotice?.(bi(`Đang tải tệp "${sample.filename}".`, `Downloading "${sample.filename}".`));
  };

  const handleDownloadSelected = async () => {
    if (selectedSamples.length === 0 || dockDownloadStatus === 'loading') return;
    if (selectedSamples.length === 1) {
      const only = selectedSamples[0];
      handleDownloadSingle(only);
      setDockDownloadStatus('success');
      scheduleDockReset(1800);
      return;
    }

    setDockDownloadStatus('loading');
    try {
      const { blob, filename } = await expensesApi.downloadDemoSamplesZip(
        selectedSamples.map(s => s.id),
      );
      triggerBlobDownload(blob, filename);
      setDockDownloadStatus('success');
      onNotice?.(
        bi(
          `Đã đóng gói và tải xuống ${selectedSamples.length} tài liệu mẫu (${filename}).`,
          `Bundled and downloaded ${selectedSamples.length} sample invoices (${filename}).`,
        ),
      );
      scheduleDockReset(2400);
    } catch (err) {
      setDockDownloadStatus('error');
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Không thể nén gói ZIP lúc này.', 'Unable to create ZIP archive right now.'),
      );
      scheduleDockReset(2400);
    }
  };

  const handleDownloadAllZip = async () => {
    if (samples.length === 0 || allZipBusy) return;
    setAllZipBusy(true);
    try {
      const { blob, filename } = await expensesApi.downloadDemoSamplesZip(samples.map(s => s.id));
      triggerBlobDownload(blob, filename);
      onNotice?.(
        bi(
          `Đã tải trọn bộ ${samples.length} tài liệu mẫu (${filename}).`,
          `Downloaded all ${samples.length} sample invoices (${filename}).`,
        ),
      );
    } catch (err) {
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Không thể tải trọn bộ mẫu ZIP lúc này.', 'Unable to download full ZIP archive.'),
      );
    } finally {
      setAllZipBusy(false);
    }
  };

  const formatTabs: Array<{ id: FormatFilter; label: string }> = [
    { id: 'all', label: bi('Tất cả', 'All') },
    { id: 'xml', label: 'XML' },
    { id: 'pdf', label: 'PDF' },
    { id: 'png', label: 'PNG' },
  ];

  const scenarioTabs: Array<{ id: ScenarioFilter; label: string }> = [
    { id: 'all', label: bi('Tất cả kịch bản', 'All scenarios') },
    { id: 'clean', label: bi('Khớp chuẩn', 'Clean') },
    { id: 'mismatch', label: bi('Lệch / B2C', 'Variance / B2C') },
    { id: 'fraud', label: 'Fraud Shield' },
    { id: 'scan_hard', label: bi('Scan khó', 'Hard scans') },
  ];

  const modalContent = (
    <AnimatePresence>
      {open && (
        <div
          data-theme="dark"
          className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-5"
        >
          {/* Backdrop */}
          <m.div
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0 }}
            transition={OVERLAY_TRANSITION}
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-[#02090c]/78 backdrop-blur-md"
          />

          {/* Modal (Desktop) / Bottom Sheet (Mobile) */}
          <m.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sample-library-modal-title"
            data-testid="sample-library-modal"
            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.96, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.97, y: 18 }}
            transition={DIALOG_TRANSITION}
            className="relative z-10 flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-[#2ec4d6]/25 bg-[#071418]/96 text-[#f2fafb] shadow-[0_32px_90px_rgba(0,0,0,0.75)] backdrop-blur-xl sm:max-h-[88vh] sm:max-w-5xl sm:rounded-3xl"
          >
            {/* Mobile drag handle indicator */}
            <div aria-hidden="true" className="flex justify-center pt-2.5 sm:hidden">
              <div className="h-1 w-10 rounded-full bg-white/22" />
            </div>

            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-6 sm:py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[#2ec4d6]/35 bg-[#0d2f38] text-[#7ce4ee]">
                  <FolderOpen className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      id="sample-library-modal-title"
                      className="m-0 text-[16px] font-semibold tracking-tight text-white sm:text-[18px]"
                    >
                      {bi('Thư viện hóa đơn mẫu', 'Sample Invoice Library')}
                    </h2>
                    <span className="rounded-full border border-[#2ec4d6]/35 bg-[#0c2e37] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#89e8f2]">
                      {samples.length} {bi('tài liệu', 'files')}
                    </span>
                  </div>
                  <p className="m-0 hidden text-[12.5px] text-[#98b8be] sm:block">
                    {bi(
                      '100% dữ liệu ẩn danh chuẩn NĐ123 v2.1.0 · Click chọn nhiều (Shift+Click chọn khoảng) · Esc đóng.',
                      '100% anonymized Decree 123 v2.1.0 samples · Click to multi-select (Shift+Click range) · Esc to close.',
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="sample-library-download-all-btn"
                  disabled={allZipBusy || samples.length === 0}
                  onClick={() => void handleDownloadAllZip()}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-[#2ec4d6]/38 bg-[#0e323c] px-3 text-[12.5px] font-semibold text-[#d9f7fa] transition-colors hover:border-[#2ec4d6]/70 hover:bg-[#13424e] disabled:opacity-55"
                >
                  {allZipBusy ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileArchive className="size-3.5 text-[#7ce4ee]" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">
                    {bi(`Tải trọn bộ ${samples.length} mẫu (.zip)`, `Download all ${samples.length} (.zip)`)}
                  </span>
                  <span className="sm:hidden">{bi('Tất cả (.zip)', 'All (.zip)')}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={bi('Đóng thư viện mẫu', 'Close sample library')}
                  data-testid="sample-library-close-btn"
                  className="inline-flex size-9 cursor-pointer items-center justify-center rounded-xl border border-white/14 bg-white/[0.04] text-[#d5e9ed] transition-colors hover:border-white/30 hover:bg-white/[0.1] hover:text-white"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Filters + Search Toolbar */}
            <div className="space-y-2.5 border-b border-white/10 bg-[#051014]/70 px-4 py-3 sm:px-6">
              <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative min-w-0 flex-1 lg:max-w-xs">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#7fa4ac]"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    data-testid="sample-library-search"
                    placeholder={bi('Tìm tên mẫu, MST, ký hiệu, tag…', 'Search title, tax ID, series, tag…')}
                    className="h-9 w-full rounded-xl border border-white/14 bg-white/[0.05] pl-9 pr-3 text-[13px] text-white placeholder:text-[#7f9fa6] focus:border-[#2ec4d6]/70 focus:outline-none focus:ring-2 focus:ring-[#2ec4d6]/25"
                  />
                </div>

                {/* Format Sliding Pill Bar */}
                <div
                  role="tablist"
                  aria-label={bi('Lọc theo định dạng', 'Filter by format')}
                  className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-white/12 bg-white/[0.04] p-1"
                >
                  {formatTabs.map(tab => {
                    const active = formatFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`sample-filter-fmt-${tab.id}`}
                        onClick={() => setFormatFilter(tab.id)}
                        className={cn(
                          'relative h-7 shrink-0 cursor-pointer rounded-lg px-2.5 text-[12px] font-semibold transition-colors',
                          active ? 'text-[#052026]' : 'text-[#b7d3d8] hover:text-white',
                        )}
                      >
                        {active && (
                          <m.span
                            layoutId="sample-lib-fmt-pill"
                            transition={FOLDER_TAB_SPRING}
                            className="absolute inset-0 rounded-lg bg-[#7ce4ee]"
                          />
                        )}
                        <span className="relative z-10">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Scenario Sliding Pill Bar */}
                <div
                  role="tablist"
                  aria-label={bi('Lọc theo kịch bản', 'Filter by scenario')}
                  className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-white/10 bg-white/[0.03] p-1"
                >
                  {scenarioTabs.map(tab => {
                    const active = scenarioFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`sample-filter-cat-${tab.id}`}
                        onClick={() => setScenarioFilter(tab.id)}
                        className={cn(
                          'relative h-7 shrink-0 cursor-pointer rounded-lg px-2.5 text-[12px] font-medium transition-colors whitespace-nowrap',
                          active ? 'text-white' : 'text-[#a6c5cb] hover:text-white',
                        )}
                      >
                        {active && (
                          <m.span
                            layoutId="sample-lib-cat-pill"
                            transition={FOLDER_TAB_SPRING}
                            className="absolute inset-0 rounded-lg border border-[#2ec4d6]/55 bg-[#12424d]"
                          />
                        )}
                        <span className="relative z-10">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2 text-[12px] text-[#a6c5cb]">
                  <span data-testid="sample-library-filtered-count">
                    {filteredSamples.length}/{samples.length} {bi('mẫu', 'items')}
                  </span>
                  <button
                    type="button"
                    data-testid="sample-library-select-all-btn"
                    disabled={filteredSamples.length === 0}
                    onClick={handleToggleSelectAll}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-white/14 bg-white/[0.05] px-2.5 text-[12px] font-medium text-[#e3f5f7] transition-colors hover:border-[#2ec4d6]/50 hover:bg-white/[0.1] disabled:opacity-45"
                  >
                    {allFilteredSelected ? (
                      <CheckSquare className="size-3.5 text-[#7ce4ee]" aria-hidden="true" />
                    ) : (
                      <Square className="size-3.5 text-[#9ebcc2]" aria-hidden="true" />
                    )}
                    <span>
                      {allFilteredSelected
                        ? bi('Bỏ chọn', 'Clear')
                        : bi(`Chọn tất cả (${filteredSamples.length})`, `Select all (${filteredSamples.length})`)}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            {/* Body: Gallery Grid + Optional Quick Peek Drawer */}
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-4 sm:px-6">
                {filteredSamples.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/14 py-14 text-center">
                    <FolderOpen className="mb-3 size-8 text-[#6b8f96]" aria-hidden="true" />
                    <p className="m-0 text-[14px] font-medium text-[#d7edf0]">
                      {bi('Không tìm thấy tài liệu mẫu khớp bộ lọc.', 'No sample invoices match your filters.')}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setFormatFilter('all');
                        setScenarioFilter('all');
                      }}
                      className="mt-3 inline-flex h-8 cursor-pointer items-center rounded-lg border border-[#2ec4d6]/40 bg-[#0d2e36] px-3 text-[12px] font-semibold text-[#90ecf5] hover:bg-[#14434e]"
                    >
                      {bi('Xóa bộ lọc', 'Reset filters')}
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredSamples.map((sample, index) => {
                      const fmt = resolveSampleFormat(sample);
                      const copy = getDemoSampleCopy(sample, locale);
                      const cat = CATEGORY_BADGE[sample.category];
                      const isSelected = selectedSet.has(sample.id);
                      const isActiveInLab = activeSampleId === sample.id;
                      const isEvaluating = evaluatingId === sample.id;

                      return (
                        <div
                          key={sample.id}
                          data-testid={`sample-card-${sample.id}`}
                          data-selected={isSelected ? 'true' : 'false'}
                          onClick={(e: ReactMouseEvent<HTMLDivElement>) =>
                            handleCardToggle(sample.id, index, e.shiftKey)
                          }
                          className={cn(
                            'group relative flex cursor-pointer flex-col gap-2.5 rounded-2xl border p-2.5 transition-[border-color,background-color,box-shadow,transform] duration-150',
                            isSelected
                              ? 'border-[#2ec4d6]/85 bg-[#0d2932]/90 ring-2 ring-[#2ec4d6]/65 shadow-[0_12px_30px_rgba(46,196,214,0.18)]'
                              : 'border-white/12 bg-white/[0.03] hover:-translate-y-0.5 hover:border-white/28 hover:bg-white/[0.06]',
                          )}
                        >
                          {/* Top-left Select Checkbox (Photos-style spring checkmark) */}
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={isSelected}
                            aria-label={bi(`Chọn ${copy.title}`, `Select ${copy.title}`)}
                            data-testid={`sample-check-${sample.id}`}
                            onClick={e => {
                              e.stopPropagation();
                              handleCardToggle(sample.id, index, e.shiftKey);
                            }}
                            className={cn(
                              'absolute left-4 top-4 z-20 flex size-6 cursor-pointer items-center justify-center rounded-lg border transition-colors',
                              isSelected
                                ? 'border-[#7ce4ee] bg-[#2ec4d6] text-[#041d24]'
                                : 'border-white/45 bg-[#041115]/80 text-transparent hover:border-[#7ce4ee]',
                            )}
                          >
                            <AnimatePresence initial={false}>
                              {isSelected && (
                                <m.span
                                  initial={prefersReducedMotion ? false : { scale: 0.4, opacity: 0 }}
                                  animate={{ scale: 1, opacity: 1 }}
                                  exit={prefersReducedMotion ? undefined : { scale: 0.5, opacity: 0 }}
                                  transition={UI_SPRING}
                                  className="inline-flex items-center justify-center"
                                >
                                  <Check className="size-3.5 stroke-[3]" aria-hidden="true" />
                                </m.span>
                              )}
                            </AnimatePresence>
                          </button>

                          {/* Preview + Desktop Hover Overlay */}
                          <div className="relative">
                            <SampleMiniPreview sample={sample} title={copy.title} />
                            {/* Desktop hover / focus-within quick actions */}
                            <div
                              onClick={e => e.stopPropagation()}
                              className="absolute inset-0 hidden items-center justify-center gap-1.5 rounded-xl bg-[#041014]/72 opacity-0 backdrop-blur-[2px] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 sm:flex"
                            >
                              <button
                                type="button"
                                title={bi('Xem nhanh', 'Quick peek')}
                                aria-label={bi(`Xem nhanh ${copy.title}`, `Quick peek ${copy.title}`)}
                                data-testid={`sample-peek-${sample.id}`}
                                onClick={() => setPeekSampleId(sample.id)}
                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-white/25 bg-[#0b232a]/92 px-2.5 text-[11.5px] font-semibold text-white hover:border-[#7ce4ee] hover:bg-[#14404d]"
                              >
                                <Eye className="size-3.5" aria-hidden="true" />
                                <span>{bi('Xem', 'Peek')}</span>
                              </button>
                              <button
                                type="button"
                                title={bi('Quét thử ngay vào Lab', 'Scan in Lab now')}
                                aria-label={bi(`Quét thử ${copy.title}`, `Scan ${copy.title}`)}
                                data-testid={`sample-scan-${sample.id}`}
                                onClick={() => {
                                  onEvaluateSample(sample.id);
                                  onClose();
                                }}
                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[#7ce4ee]/50 bg-[#2ec4d6] px-2.5 text-[11.5px] font-semibold text-[#041d24] hover:bg-[#6ae0ec]"
                              >
                                {isEvaluating ? (
                                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Play className="size-3.5" aria-hidden="true" />
                                )}
                                <span>{bi('Quét', 'Scan')}</span>
                              </button>
                              <button
                                type="button"
                                title={bi('Tải tệp lẻ', 'Download file')}
                                aria-label={bi(`Tải ${sample.filename}`, `Download ${sample.filename}`)}
                                onClick={() => handleDownloadSingle(sample)}
                                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-[#0b232a]/92 text-white hover:border-[#7ce4ee] hover:bg-[#14404d]"
                              >
                                <Download className="size-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>

                          {/* Card Info */}
                          <div className="flex flex-1 flex-col gap-1.5 px-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                                  cat.className,
                                )}
                              >
                                {locale === 'en' ? cat.labelEn : cat.labelVi}
                              </span>
                              {sample.featured && (
                                <span className="rounded-full border border-[#7ce4ee]/35 bg-[#0c313b] px-2 py-0.5 text-[10px] font-medium text-[#a3f1f8]">
                                  {bi('Nổi bật', 'Featured')}
                                </span>
                              )}
                              {isActiveInLab && (
                                <span className="rounded-full border border-white/25 bg-white/10 px-2 py-0.5 text-[10px] font-medium text-white">
                                  {bi('Đang mở', 'Active')}
                                </span>
                              )}
                            </div>

                            <h3 className="m-0 line-clamp-2 text-[13px] font-semibold leading-snug text-[#f4fbfc]">
                              {copy.title}
                            </h3>

                            <div className="mt-auto flex items-center justify-between gap-2 pt-1 font-mono text-[10.5px] text-[#97b8bf]">
                              <span className="inline-flex items-center gap-1 truncate">
                                <FormatGlyph format={fmt} className="size-3 shrink-0" />
                                <span className="truncate">{sample.filename}</span>
                              </span>
                              <span className="shrink-0">{formatBytes(sample.fileSizeBytes)}</span>
                            </div>

                            {/* Mobile / Touch always-visible compact action strip */}
                            <div
                              onClick={e => e.stopPropagation()}
                              className="mt-1 grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2 sm:hidden"
                            >
                              <button
                                type="button"
                                onClick={() => setPeekSampleId(sample.id)}
                                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-lg border border-white/14 bg-white/[0.04] text-[11.5px] font-medium text-[#dff3f6]"
                              >
                                <Eye className="size-3.5" aria-hidden="true" />
                                <span>{bi('Xem', 'Peek')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onEvaluateSample(sample.id);
                                  onClose();
                                }}
                                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-lg bg-[#2ec4d6] text-[11.5px] font-semibold text-[#041d24]"
                              >
                                <Play className="size-3.5" aria-hidden="true" />
                                <span>{bi('Quét', 'Scan')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadSingle(sample)}
                                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-lg border border-white/14 bg-white/[0.04] text-[11.5px] font-medium text-[#dff3f6]"
                              >
                                <Download className="size-3.5" aria-hidden="true" />
                                <span>{bi('Tải', 'Save')}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Quick Peek Side Drawer (Desktop right panel / Mobile overlay sheet) */}
              <AnimatePresence>
                {peekSample && (() => {
                  const pFmt = resolveSampleFormat(peekSample);
                  const pCopy = getDemoSampleCopy(peekSample, locale);
                  const pCat = CATEGORY_BADGE[peekSample.category];
                  const pDiff = DIFFICULTY_META[peekSample.difficulty ?? 'standard'];
                  const pSelected = selectedSet.has(peekSample.id);

                  return (
                    <m.aside
                      key="quick-peek"
                      data-testid="sample-library-quick-peek"
                      initial={prefersReducedMotion ? false : { x: 40, opacity: 0 }}
                      animate={{ x: 0, opacity: 1 }}
                      exit={prefersReducedMotion ? undefined : { x: 40, opacity: 0 }}
                      transition={DIALOG_TRANSITION}
                      className="absolute inset-0 z-30 flex flex-col border-l border-white/12 bg-[#061317]/98 backdrop-blur-xl sm:static sm:w-[340px] sm:shrink-0"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                        <span className="text-[13px] font-semibold text-[#e6f6f8]">
                          {bi('Xem nhanh tài liệu', 'Quick Peek')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPeekSampleId(null)}
                          aria-label={bi('Đóng xem nhanh', 'Close quick peek')}
                          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-white/14 bg-white/[0.04] text-[#cfe4e8] hover:text-white"
                        >
                          <X className="size-4" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-24 sm:pb-4">
                        {pFmt === 'png' ? (
                          <div className="overflow-hidden rounded-xl border border-white/14 bg-[#030d10]">
                            <img
                              src={expensesApi.downloadDemoSampleUrl(peekSample.id)}
                              alt={pCopy.title}
                              className="max-h-60 w-full object-contain"
                            />
                          </div>
                        ) : (
                          <SampleMiniPreview sample={peekSample} title={pCopy.title} />
                        )}

                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={cn('rounded-full border px-2 py-0.5 text-[10.5px] font-semibold', pCat.className)}>
                              {locale === 'en' ? pCat.labelEn : pCat.labelVi}
                            </span>
                            <span className={cn('rounded-full border px-2 py-0.5 text-[10.5px] font-medium', pDiff.className)}>
                              {bi('Độ khó', 'Difficulty')}: {locale === 'en' ? pDiff.labelEn : pDiff.labelVi}
                            </span>
                          </div>
                          <h3 className="m-0 text-[15px] font-semibold leading-snug text-white">
                            {pCopy.title}
                          </h3>
                          <p className="m-0 text-[12.5px] leading-relaxed text-[#a8c6cc]">
                            {pCopy.subtitle}
                          </p>
                        </div>

                        <dl className="m-0 space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-[12px]">
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('Tệp', 'File')}</dt>
                            <dd className="m-0 truncate font-mono text-[#e9f7f9]">{peekSample.filename}</dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('Kích thước', 'Size')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">{formatBytes(peekSample.fileSizeBytes)}</dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('Ký hiệu / Số', 'Series / No.')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">
                              {peekSample.invoiceSeries ?? '—'} · {peekSample.invoiceNumber ?? '—'}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('Ngày lập', 'Issue date')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">
                              {peekSample.issueDate ? formatDateVi(peekSample.issueDate, locale) : '—'}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                            <dt className="text-[#8fb0b7]">{bi('Tiền hàng dự kiến', 'Expected subtotal')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">
                              {formatVnd(peekSample.expectedSubtotalVnd, locale)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('Thuế GTGT dự kiến', 'Expected VAT')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">
                              {formatVnd(peekSample.expectedVatVnd, locale)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-semibold">
                            <dt className="text-[#cfe6ea]">{bi('Tổng cộng dự kiến', 'Expected total')}</dt>
                            <dd className="m-0 font-mono text-[#7ce4ee]">
                              {formatVnd(peekSample.expectedTotalVnd, locale)}
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                            <dt className="text-[#8fb0b7]">{bi('MST người bán', 'Seller tax ID')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">{peekSample.vendorTaxCode}</dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[#8fb0b7]">{bi('MST người mua', 'Buyer tax ID')}</dt>
                            <dd className="m-0 font-mono text-[#e9f7f9]">{peekSample.buyerTaxCode}</dd>
                          </div>
                        </dl>

                        {peekSample.tags && peekSample.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {peekSample.tags.map(tag => (
                              <span
                                key={tag}
                                className="rounded-md border border-white/14 bg-white/[0.05] px-2 py-0.5 text-[11px] text-[#c5e0e5]"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2 border-t border-white/10 bg-[#051014] p-3.5">
                        <button
                          type="button"
                          onClick={() => {
                            onEvaluateSample(peekSample.id);
                            onClose();
                          }}
                          className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#2ec4d6] text-[13px] font-semibold text-[#041d24] transition-colors hover:bg-[#6ee2ee]"
                        >
                          <Play className="size-4" aria-hidden="true" />
                          <span>{bi('Quét thử ngay vào Lab', 'Scan in Lab now')}</span>
                        </button>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const idx = filteredSamples.findIndex(s => s.id === peekSample.id);
                              handleCardToggle(peekSample.id, idx >= 0 ? idx : 0, false);
                            }}
                            className={cn(
                              'inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-medium transition-colors',
                              pSelected
                                ? 'border-[#2ec4d6]/65 bg-[#0e343e] text-[#9ff0f8]'
                                : 'border-white/16 bg-white/[0.05] text-[#e1f3f6] hover:bg-white/[0.1]',
                            )}
                          >
                            <Check className="size-3.5" aria-hidden="true" />
                            <span>{pSelected ? bi('Đã chọn', 'Selected') : bi('Chọn tải', 'Select')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadSingle(peekSample)}
                            className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-white/16 bg-white/[0.05] text-[12.5px] font-medium text-[#e1f3f6] hover:bg-white/[0.1]"
                          >
                            <Download className="size-3.5" aria-hidden="true" />
                            <span>{bi('Tải tệp gốc', 'Download')}</span>
                          </button>
                        </div>
                      </div>
                    </m.aside>
                  );
                })()}
              </AnimatePresence>

              {/* Floating Selection Dock */}
              <AnimatePresence>
                {selectedIds.length > 0 && (
                  <m.div
                    key="selection-dock"
                    data-testid="sample-library-selection-dock"
                    initial={prefersReducedMotion ? false : { y: 24, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={prefersReducedMotion ? undefined : { y: 24, opacity: 0 }}
                    transition={UI_SPRING}
                    className="pointer-events-auto absolute bottom-3 left-1/2 z-40 flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#2ec4d6]/45 bg-[#092128]/95 px-3.5 py-2.5 shadow-[0_18px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl sm:bottom-4 sm:w-auto sm:flex-nowrap sm:px-4"
                  >
                    <div className="flex items-center gap-2.5 text-[13px]">
                      <span className="inline-flex size-6 items-center justify-center rounded-full bg-[#2ec4d6] font-mono text-[12px] font-bold text-[#041d24]">
                        {selectedIds.length}
                      </span>
                      <div className="leading-tight">
                        <div className="font-semibold text-white">
                          {bi(`Đã chọn ${selectedIds.length} tài liệu`, `${selectedIds.length} selected`)}
                        </div>
                        <div className="font-mono text-[11px] text-[#9ec4cb]">
                          {formatBytes(selectedTotalBytes)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedIds([])}
                        className="inline-flex h-9 cursor-pointer items-center rounded-full border border-white/16 bg-white/[0.06] px-3 text-[12.5px] font-medium text-[#d5ecef] hover:bg-white/[0.12]"
                      >
                        {bi('Bỏ chọn', 'Clear')}
                      </button>

                      {selectedIds.length === 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            onEvaluateSample(selectedIds[0]);
                            onClose();
                          }}
                          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[#7ce4ee]/50 bg-[#0d3540] px-3 text-[12.5px] font-semibold text-[#baf6fb] hover:bg-[#144a58]"
                        >
                          <Play className="size-3.5" aria-hidden="true" />
                          <span>{bi('Quét thử', 'Scan')}</span>
                        </button>
                      )}

                      <ActionMorphPill
                        status={dockDownloadStatus}
                        surface="forest"
                        size="sm"
                        data-testid="sample-library-dock-download-btn"
                        idleIcon={<Download className="size-3.5" aria-hidden="true" />}
                        idleLabel={
                          selectedIds.length === 1
                            ? bi('Tải 1 tệp gốc', 'Download 1 file')
                            : bi(`Tải ${selectedIds.length} tệp (.zip)`, `Download ${selectedIds.length} (.zip)`)
                        }
                        loadingLabel={bi('Đang nén ZIP…', 'Creating ZIP…')}
                        successLabel={bi(`Đã tải ${selectedIds.length} tệp`, `Downloaded ${selectedIds.length}`)}
                        errorLabel={bi('Thử lại', 'Retry')}
                        onClick={() => void handleDownloadSelected()}
                      />
                    </div>
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          </m.div>
        </div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modalContent, document.body);
}
