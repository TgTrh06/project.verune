import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type {
  DemoAccountDescriptor,
  DemoEvaluateResponse,
  DemoSampleDescriptor,
  DemoSandboxResponse,
} from '@verune/contracts';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Download,
  FileCode2,
  FileImage,
  FileText,
  FlaskConical,
  FolderOpen,
  Loader2,
  LogIn,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import { login } from '../../shared/auth/auth';
import { VeruneLogo } from '../../shared/components/brand/BrandMark';
import {
  DocumentScanViewer,
  FieldConnectorOverlay,
  type ScanFieldTone,
} from '../../shared/components/scan';
import { ActionMorphPill, type ActionMorphStatus } from '../../shared/components/ui/action-morph-pill';
import { CopyButton } from '../../shared/components/ui/copy-button';
import { FileDropzone } from '../../shared/components/ui/file-dropzone';
import { SlowLoadingNotice, useSlowLoading } from '../../shared/components/ui/loading-feedback';
import {
  biText,
  getDemoSampleCopy,
  getFraudCodeLabel,
  getFraudFlagMessage,
  getLocale,
  getMismatchReasonMessage,
  LanguageControl,
  useI18n,
} from '../../shared/i18n';
import { cn } from '../../shared/lib/cn';
import { formatDateVi, formatVnd, getRoleLabel } from '../../shared/lib/format';
import { SOFT_EASE } from '../../shared/lib/motion';
import { SampleLibraryModal } from './SampleLibraryModal';

const CATEGORY_META: Record<
  DemoSampleDescriptor['category'],
  { labelVi: string; labelEn: string; className: string }
> = {
  clean: {
    labelVi: 'Khớp chuẩn',
    labelEn: 'Clean Match',
    className: 'border-[#89ddb4]/30 bg-[#143528]/85 text-[#9ee7c3]',
  },
  mismatch: {
    labelVi: 'Lệch số tiền',
    labelEn: 'Variance',
    className: 'border-[#d3b77a]/35 bg-[#3c2d17]/80 text-[#ffce86]',
  },
  fraud: {
    labelVi: 'Cảnh báo bất thường',
    labelEn: 'Fraud Alert',
    className: 'border-[#ff9da1]/35 bg-[#49252a]/85 text-[#ffadb4]',
  },
};

const LAB_SPRING = {
  duration: 0.24,
  ease: SOFT_EASE,
};

function staggerStyle(ms: number): CSSProperties {
  return { '--stagger-delay': `${ms}ms` } as CSSProperties;
}

function SampleIcon({ mimeType }: { mimeType: string }) {
  if (mimeType.includes('xml')) return <FileCode2 className="size-4 text-[#7ce4ee]" aria-hidden="true" />;
  if (mimeType.startsWith('image/')) return <FileImage className="size-4 text-[#d3b77a]" aria-hidden="true" />;
  return <FileText className="size-4 text-[#bccdeb]" aria-hidden="true" />;
}

function formatLabel(mimeType: string): string {
  if (mimeType.includes('xml')) return 'XML';
  if (mimeType.includes('pdf')) return 'PDF';
  if (mimeType.includes('png')) return 'PNG';
  return 'FILE';
}

const DEMO_CACHE_OWNER = 'public:demo';
const DEMO_CACHE_KEY = 'samples-and-config';
const DEMO_CACHE_FRESH_MS = 5 * 60 * 1000;

export function ShowcaseView({
  signedIn,
  defaultSignedInHash = '#overview',
  onNotice,
  onSignedIn,
  onNavigate,
  sharedStage = false,
}: {
  signedIn: boolean;
  defaultSignedInHash?: string;
  onNotice?: (text: string) => void;
  onSignedIn?: () => void;
  onNavigate?: (hash: string) => void;
  sharedStage?: boolean;
}) {
  const prefersReducedMotion = useReducedMotion();
  const { locale, bi } = useI18n();
  const cachedDemo = readViewCache<{
    samples: DemoSampleDescriptor[];
    presetAccounts: DemoAccountDescriptor[];
  }>(DEMO_CACHE_OWNER, DEMO_CACHE_KEY, DEMO_CACHE_FRESH_MS);
  const [samples, setSamples] = useState<DemoSampleDescriptor[]>(cachedDemo?.samples ?? []);
  const [presetAccounts, setPresetAccounts] = useState<DemoAccountDescriptor[]>(
    cachedDemo?.presetAccounts ?? [],
  );
  const [loading, setLoading] = useState(!cachedDemo);
  const [error, setError] = useState('');

  // Isolated sandbox provisioning
  const [sandbox, setSandbox] = useState<DemoSandboxResponse | null>(null);
  const [sandboxStatus, setSandboxStatus] = useState<ActionMorphStatus>('idle');
  const [sandboxError, setSandboxError] = useState('');
  const [loggingInEmail, setLoggingInEmail] = useState<string | null>(null);

  // Interactive 2-column OCR & Fraud lab (+ ephemeral real user upload + 2-way Bezier connectors)
  const [selectedId, setSelectedId] = useState<string | null>(
    cachedDemo?.samples[0]?.id ?? null,
  );
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deepScanning, setDeepScanning] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [result, setResult] = useState<DemoEvaluateResponse | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryBtnRef = useRef<HTMLButtonElement | null>(null);
  const labWorkbenchRef = useRef<HTMLDivElement | null>(null);
  const labDocAnchorsRef = useRef<Map<string, HTMLElement>>(new Map());
  const labFieldAnchorsRef = useRef<Map<string, HTMLElement>>(new Map());
  const [hoveredField, setHoveredField] = useState<string | null>(null);
  const [pinnedField, setPinnedField] = useState<string | null>(null);
  const [showScanOverlays, setShowScanOverlays] = useState(true);
  const [viewportRev, setViewportRev] = useState(0);
  const [scanNonce, setScanNonce] = useState(0);
  const activeField = hoveredField ?? pinnedField;

  const registerLabDocAnchor = useCallback((fieldKey: string, el: HTMLElement | null) => {
    if (el) labDocAnchorsRef.current.set(fieldKey, el);
    else labDocAnchorsRef.current.delete(fieldKey);
  }, []);
  const getLabDocAnchor = useCallback((fieldKey: string) => labDocAnchorsRef.current.get(fieldKey) ?? null, []);
  const getLabFieldAnchor = useCallback((fieldKey: string) => labFieldAnchorsRef.current.get(fieldKey) ?? null, []);
  const bumpLabViewport = useCallback(() => setViewportRev(v => v + 1), []);
  const handleSelectLabDocField = useCallback((fieldKey: string) => {
    setPinnedField(curr => (curr === fieldKey ? null : fieldKey));
    const card = labFieldAnchorsRef.current.get(fieldKey);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const slowInitial = useSlowLoading(loading, 4000);
  const slowSandbox = useSlowLoading(sandboxStatus === 'loading', 4000);
  const slowEval = useSlowLoading(runningId !== null, 4000);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.length = 0;
    };
  }, []);

  const loadSamples = useCallback(async (force = false, signal?: AbortSignal) => {
    if (!force && isViewCacheFresh(DEMO_CACHE_OWNER, DEMO_CACHE_KEY, DEMO_CACHE_FRESH_MS)) {
      setLoading(false);
      return;
    }
    const hasCached = Boolean(readViewCache(DEMO_CACHE_OWNER, DEMO_CACHE_KEY, DEMO_CACHE_FRESH_MS));
    if (!hasCached) setLoading(true);
    setError('');
    try {
      const [sampleRes, cfgRes] = await Promise.all([
        expensesApi.listDemoSamples(signal),
        expensesApi.getDemoConfig(signal).catch(() => ({ demoMode: false, accounts: [] })),
      ]);
      if (signal?.aborted) return;
      const accounts = cfgRes.demoMode ? cfgRes.accounts : [];
      setSamples(sampleRes.samples);
      setPresetAccounts(accounts);
      writeViewCache(DEMO_CACHE_OWNER, DEMO_CACHE_KEY, {
        samples: sampleRes.samples,
        presetAccounts: accounts,
      });
      if (sampleRes.samples.length > 0) {
        setSelectedId(prev => prev ?? sampleRes.samples[0].id);
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      setError(
        err instanceof Error
          ? err.message
          : biText(getLocale(), 'Không thể tải danh sách hóa đơn mẫu.', 'Unable to load sample invoices.'),
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = biText(
      locale,
      'Sandbox OCR & Tài khoản Demo · Verune',
      'OCR Sandbox & Demo Accounts · Verune',
    );
  }, [locale]);

  useEffect(() => {
    const controller = new AbortController();
    void loadSamples(false, controller.signal);
    return () => controller.abort();
  }, [loadSamples]);

  const handleCreateSandbox = async () => {
    if (sandboxStatus === 'loading') return;
    setSandboxStatus('loading');
    setSandboxError('');
    try {
      const created = await expensesApi.createDemoSandbox();
      setSandbox(created);
      setSandboxStatus('success');
      onNotice?.(
        bi(
          'Đã khởi tạo không gian Demo độc lập với 3 tài khoản vai trò và 6 hồ sơ mẫu.',
          'Provisioned isolated Demo Sandbox with 3 role accounts and 6 seeded invoices.',
        ),
      );
      timersRef.current.push(window.setTimeout(() => setSandboxStatus('idle'), 2600));
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : bi('Không thể tạo tài khoản Demo lúc này.', 'Unable to provision Demo Sandbox right now.');
      setSandboxError(msg);
      setSandboxStatus('error');
      onNotice?.(msg);
      timersRef.current.push(window.setTimeout(() => setSandboxStatus('idle'), 2200));
    }
  };

  const handleQuickSignIn = async (acc: DemoAccountDescriptor) => {
    setLoggingInEmail(acc.email);
    try {
      await login({ email: acc.email, password: acc.password });
      onNotice?.(
        bi(
          `Đã đăng nhập ${getRoleLabel(acc.role, locale)}.`,
          `Signed in as ${getRoleLabel(acc.role, locale)}.`,
        ),
      );
      onSignedIn?.();
    } catch (err) {
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Đăng nhập nhanh thất bại.', 'Quick sign-in failed.'),
      );
    } finally {
      setLoggingInEmail(null);
    }
  };

  const handleEvaluate = async (sampleId: string) => {
    setSelectedId(sampleId);
    setUploadedFile(null);
    setPinnedField(null);
    setRunningId(sampleId);
    try {
      const evaluated = await expensesApi.evaluateDemoSample(sampleId);
      setResult(evaluated);
      setScanNonce(n => n + 1);
    } catch (err) {
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Không thể chạy trích xuất hóa đơn mẫu.', 'Unable to run sample invoice OCR.'),
      );
    } finally {
      setRunningId(null);
    }
  };

  const handleUserUpload = async (file: File) => {
    setUploadedFile(file);
    setSelectedId('user-upload');
    setPinnedField(null);
    setRunningId('user-upload');
    try {
      const evaluated = await expensesApi.evaluateDemoUpload(file);
      setResult(evaluated);
      setScanNonce(n => n + 1);
      onNotice?.(
        bi(
          `Đã trích xuất tệp "${file.name}" trực tiếp trong bộ nhớ (không lưu trữ).`,
          `Parsed "${file.name}" ephemerally in memory (not stored).`,
        ),
      );
    } catch (err) {
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Không thể đọc tệp hóa đơn vừa tải lên.', 'Unable to parse uploaded invoice file.'),
      );
    } finally {
      setRunningId(null);
    }
  };

  const handleForceDeepScan = async () => {
    if (deepScanning || runningId !== null) return;
    setDeepScanning(true);
    try {
      const evaluated =
        uploadedFile && selectedId === 'user-upload'
          ? await expensesApi.evaluateDemoUpload(uploadedFile, { forceVlm: true })
          : activeSample
            ? await expensesApi.evaluateDemoSample(activeSample.id, { forceVlm: true })
            : null;
      if (evaluated) {
        setResult(evaluated);
        setScanNonce(n => n + 1);
        onNotice?.(
          bi(
            'Đã hoàn tất Quét sâu AI Vision (bỏ qua cache & Smart-Skip).',
            'Deep AI Vision Scan completed (cache & Smart-Skip bypassed).',
          ),
        );
      }
    } catch (err) {
      onNotice?.(
        err instanceof Error
          ? err.message
          : bi('Không thể quét sâu AI Vision lúc này.', 'Deep AI Vision scan failed.'),
      );
    } finally {
      setDeepScanning(false);
    }
  };

  const go = (hash: string) => {
    if (onNavigate) onNavigate(hash);
    else location.hash = hash.startsWith('#') ? hash : `#${hash}`;
  };

  const activeSample = samples.find(s => s.id === selectedId) ?? samples[0] ?? null;
  const featuredList = samples.filter(s => s.featured);
  const featuredSamples = featuredList.length > 0 ? featuredList : samples.slice(0, 4);
  const isNonFeaturedActive =
    Boolean(activeSample) &&
    selectedId !== 'user-upload' &&
    !featuredSamples.some(s => s.id === activeSample?.id);

  return (
    <div
      data-theme="dark"
      className={cn(
        'relative min-h-dvh w-full overflow-x-hidden text-[#f4fafb]',
        !sharedStage && 'bg-[#061417]',
      )}
    >
      {!sharedStage && (
        <>
          <img
            src="/login-stage-vero.webp"
            alt=""
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 h-full w-full object-cover object-[70%_40%] opacity-42 select-none"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_75%_20%,rgba(12,43,48,0.48)_0%,rgba(6,20,23,0.88)_58%,rgba(4,13,16,0.96)_100%)]"
          />
        </>
      )}

      {/* Frosted Glass Topbar (light blur for smooth 60fps scroll) */}
      <header className="sticky top-0 z-30 border-b border-white/12 bg-[#08191e]/92 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-2 px-3 sm:h-15 sm:gap-3 sm:px-6 lg:px-8">
          <a
            href="#login"
            aria-label="Verune"
            onClick={e => {
              e.preventDefault();
              go(signedIn ? defaultSignedInHash : 'login');
            }}
            className="inline-flex shrink-0 items-center text-[#f6fafb] no-underline transition-opacity hover:opacity-90"
          >
            <VeruneLogo
              iconClassName="size-7 rounded-lg ring-1 ring-white/15"
              wordmarkClassName="h-[17px] w-auto text-[#f6fafb] sm:h-[18px]"
            />
          </a>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <LanguageControl variant="glass" />
            {signedIn ? (
              <button
                type="button"
                onClick={() => go(defaultSignedInHash)}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[#f6fafb] px-3 text-[13px] font-semibold text-[#0c2b30] transition-[background-color,transform] duration-150 hover:bg-[#dff6f9] active:scale-[0.985] sm:px-4 sm:text-[13.5px]"
              >
                <span className="hidden sm:inline">{bi('Vào không gian làm việc', 'Open Workspace')}</span>
                <span className="sm:hidden">{bi('Vào app', 'App')}</span>
                <ArrowRight className="size-3.5 sm:size-4" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => go('login')}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-white/16 bg-white/[0.06] px-3 text-[13px] font-medium text-[#f2fafb] transition-[background-color,border-color,transform] duration-150 hover:border-[#2ec4d6]/55 hover:bg-white/[0.11] active:scale-[0.985] sm:px-4 sm:text-[13.5px]"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{bi('Đăng nhập doanh nghiệp', 'Enterprise Sign In')}</span>
                <span className="sm:hidden">{bi('Đăng nhập', 'Sign In')}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-[1600px] space-y-4 px-3 py-4 sm:space-y-6 sm:px-6 sm:py-10 lg:px-8">
        {/* Bento Section 1: Hero + 1-Click Isolated 3-Role Sandbox Generator */}
        <section
          className="auth-stagger relative overflow-hidden rounded-[20px] border border-white/14 shadow-[0_24px_70px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.08)] sm:rounded-[24px]"
          style={staggerStyle(30)}
        >
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[#09181c]/95" />
          <div className="relative z-10 p-4 sm:p-8">
            <div className="flex min-w-0 flex-col justify-between gap-4 sm:gap-6 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1 max-w-2xl space-y-2 sm:space-y-2.5">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#2ec4d6]/34 bg-[#0d2e35]/85 px-3 py-1 font-mono text-[11px] font-medium text-[#7ce4ee] sm:text-[11.5px]">
                  <FlaskConical className="size-3.5" aria-hidden="true" />
                  <span>{bi('Sandbox trực tuyến · Không cần đăng ký', 'Live Sandbox · No sign-up required')}</span>
                </div>
                <h1 className="m-0 text-[20px] leading-tight font-semibold tracking-tight text-balance text-[#f6fafb] sm:text-[28px]">
                  {bi('Tạo tài khoản Demo & Thử nghiệm OCR 8 trường', 'Instant Demo Sandbox & 8-Field OCR Lab')}
                </h1>
                <p className="m-0 text-[13px] leading-relaxed text-[#9cbac1] sm:text-[14px]">
                  <span className="hidden sm:inline">
                    {bi(
                      'Khởi tạo ngay một doanh nghiệp mẫu tách biệt kèm đầy đủ 3 vai trò (Quản trị viên, Kế toán, Nhà cung cấp), 6 hồ sơ chi phí đa trạng thái (đã duyệt TT80, chờ duyệt, lệch số tiền, cảnh báo Fraud, quá hạn) và thử nghiệm bộ trích xuất NĐ123 trực tiếp.',
                      'Provision an isolated demo enterprise with all 3 roles (Admin, Accountant, Vendor), 6 rich multi-status invoices (TT80 approved, proposed, variance, fraud alert, overdue), and test Decree 123 OCR live.',
                    )}
                  </span>
                  <span className="sm:hidden">
                    {bi(
                      'Khởi tạo ngay doanh nghiệp mẫu 3 vai trò (Admin, Kế toán, NCC) và quét thử OCR 8 trường NĐ123 trực tiếp.',
                      'Provision a 3-role demo enterprise (Admin, Accountant, Vendor) and test Decree 123 8-field OCR live.',
                    )}
                  </span>
                </p>
              </div>

              <div className="flex w-full min-w-0 shrink-0 flex-col items-stretch gap-2 sm:w-auto sm:items-start lg:max-w-[320px] lg:items-end">
                <ActionMorphPill
                  surface="forest"
                  size="md"
                  status={sandboxStatus}
                  className="w-full sm:w-auto"
                  idleLabel={
                    sandbox
                      ? bi('Tạo bộ tài khoản Demo mới', 'Generate New Demo Sandbox')
                      : bi('Tạo tài khoản Demo 1 chạm', 'Create 1-Click Demo Sandbox')
                  }
                  loadingLabel={bi('Đang khởi tạo doanh nghiệp…', 'Provisioning enterprise…')}
                  successLabel={bi('Đã tạo 3 tài khoản!', 'Created 3 accounts!')}
                  errorLabel={bi('Khởi tạo thất bại · Thử lại', 'Failed · Try again')}
                  idleIcon={<Sparkles className="size-4 shrink-0 text-[#0c6b78]" aria-hidden="true" />}
                  onClick={() => void handleCreateSandbox()}
                  data-testid="create-demo-sandbox-btn"
                />
                <span className="text-center text-[11.5px] leading-snug text-balance text-[#84a6ae] sm:text-left sm:text-[12px] lg:text-right">
                  {bi(
                    'Mật khẩu ngẫu nhiên bảo mật · Đăng nhập 1 chạm ngay bên dưới',
                    'Secure random passwords · 1-click sign-in below',
                  )}
                </span>
              </div>
            </div>

            {slowSandbox && (
              <div className="mt-4">
                <SlowLoadingNotice visible={slowSandbox} />
              </div>
            )}

            {sandboxError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-[#ff9da1]/35 bg-[#49252a]/75 px-4 py-3 text-[13.5px] text-[#ffd2d6]"
              >
                {sandboxError}
              </div>
            )}

            <AnimatePresence initial={false}>
              {sandbox && (
                <m.div
                  key={sandbox.organizationId}
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? undefined : { opacity: 0, y: -8 }}
                  transition={LAB_SPRING}
                  data-testid="demo-sandbox-credentials"
                  className="mt-6 space-y-4 border-t border-white/12 pt-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13.5px]">
                    <div className="flex items-center gap-2 font-semibold text-[#f4fafb]">
                      <Building2 className="size-4 text-[#7ce4ee]" aria-hidden="true" />
                      <span>{sandbox.organizationName}</span>
                      <span className="shrink-0 whitespace-nowrap rounded-md border border-white/14 bg-white/[0.05] px-2 py-0.5 font-mono text-[12px] text-[#d3b77a]">
                        {bi('MST', 'Tax ID')} {sandbox.taxCode}
                      </span>
                    </div>
                    <span className="text-[12.5px] text-[#92b4bc]">
                      {bi(
                        `Sẵn ${sandbox.seededVendorsCount} nhà cung cấp · ${sandbox.seededExpensesCount} khoản chi phí mẫu`,
                        `Seeded ${sandbox.seededVendorsCount} vendors · ${sandbox.seededExpensesCount} sample expenses`,
                      )}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {sandbox.accounts.map(acc => {
                      const busy = loggingInEmail === acc.email;
                      return (
                        <div
                          key={acc.email}
                          className="flex flex-col justify-between gap-3 rounded-2xl border border-white/12 bg-white/[0.04] p-4 transition-[border-color,background-color,transform] duration-150 hover:-translate-y-0.5 hover:border-[#2ec4d6]/45 hover:bg-white/[0.07]"
                        >
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[14px] font-semibold text-[#f6fafb]">
                                {getRoleLabel(acc.role, locale)}
                              </span>
                              <span className="rounded-md border border-[#2ec4d6]/34 bg-[#0d2e35]/85 px-2 py-0.5 font-mono text-[11px] uppercase text-[#7ce4ee]">
                                {acc.role}
                              </span>
                            </div>
                            <div className="space-y-1.5 font-mono text-[12px]">
                              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-white/10 bg-[#061417]/75 px-2.5 py-1.5">
                                <span className="truncate text-[#e2f1f4]">{acc.email}</span>
                                <CopyButton value={acc.email} label={bi('Sao chép email', 'Copy email')} compact />
                              </div>
                              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-white/10 bg-[#061417]/75 px-2.5 py-1.5">
                                <span className="truncate text-[#a9c7cc]">{acc.password}</span>
                                <CopyButton
                                  value={acc.password}
                                  label={bi('Sao chép mật khẩu', 'Copy password')}
                                  compact
                                />
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={loggingInEmail !== null}
                            onClick={() => void handleQuickSignIn(acc)}
                            className="inline-flex min-h-10 h-auto w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#f6fafb] px-3 py-2 text-center text-[13.5px] font-semibold text-[#0c2b30] transition-[background-color,transform] duration-150 hover:bg-[#dff6f9] active:scale-[0.985] disabled:opacity-55"
                          >
                            {busy ? (
                              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <LogIn className="size-4" aria-hidden="true" />
                            )}
                            <span>
                              {busy
                                ? bi('Đang đăng nhập…', 'Signing in…')
                                : bi('Đăng nhập vai trò này', 'Sign in as this role')}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </m.div>
              )}
            </AnimatePresence>

            {!sandbox && presetAccounts.length > 0 && (
              <div className="mt-5 border-t border-white/10 pt-4">
                <p className="m-0 mb-2.5 text-[12px] font-medium uppercase tracking-wider text-[#9bb3a7]">
                  {bi('Hoặc đăng nhập nhanh tài khoản Demo dùng chung', 'Or quick sign-in with shared demo accounts')}
                </p>
                <div className="flex flex-wrap gap-2">
                  {presetAccounts.map(acc => (
                    <button
                      key={acc.email}
                      type="button"
                      disabled={loggingInEmail !== null}
                      onClick={() => void handleQuickSignIn(acc)}
                      className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-white/14 bg-white/[0.05] px-3.5 text-[13px] font-medium text-[#e6f4f7] transition-[border-color,background-color] hover:border-[#2ec4d6]/55 hover:bg-white/[0.1] disabled:opacity-55"
                    >
                      <LogIn className="size-3.5 text-[#7ce4ee]" aria-hidden="true" />
                      <span>{getRoleLabel(acc.role, locale)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Bento Section 2: Compact Top Sample Bar + 52/48 Interactive Scan Workbench with 2-Way Bezier Connectors */}
        <section
          className="auth-stagger space-y-4 rounded-[20px] border border-white/14 bg-[#09181c]/92 p-3.5 shadow-[0_24px_60px_rgba(0,0,0,0.45)] sm:rounded-[24px] sm:p-6"
          style={staggerStyle(140)}
          data-testid="demo-samples-grid"
        >
          {/* Compact Top Selector Strip + Dropzone */}
          <div className="flex flex-col gap-3 border-b border-white/10 pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="m-0 text-[16px] font-semibold tracking-tight text-[#f8f7f2] sm:text-[17px]">
                  {bi('Phòng Lab Quét Tài Liệu OCR & Fraud Shield', 'Interactive OCR Scan & Fraud Shield Lab')}
                </h2>
                <p className="m-0 mt-0.5 text-[12.5px] text-[#9eb6aa] sm:text-[13px]">
                  <span className="hidden lg:inline">
                    {bi(
                      'Chọn mẫu NĐ123 hoặc kéo thả hóa đơn thật — di chuột lên trường để thấy dây nối Bezier chỉ đúng vị trí trên chứng từ.',
                      'Pick a Decree 123 sample or drop your own invoice — hover any field to trace its exact source position with Bezier connectors.',
                    )}
                  </span>
                  <span className="lg:hidden">
                    {bi(
                      'Vuốt ngang chọn mẫu NĐ123 — chạm vào trường hoặc khung BBox để tự cuộn & highlight 2 chiều.',
                      'Swipe to pick a Decree 123 sample — tap any field or BBox to scroll & highlight both ways.',
                    )}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {samples.length > 0 && (
                  <button
                    ref={libraryBtnRef}
                    type="button"
                    data-testid="open-sample-library-btn"
                    onClick={() => setLibraryOpen(true)}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#2ec4d6]/45 bg-[#0e323c] px-3 text-[12px] font-semibold text-[#c5f6fb] transition-colors hover:border-[#7ce4ee]/80 hover:bg-[#144452]"
                  >
                    <FolderOpen className="size-3.5 text-[#7ce4ee]" aria-hidden="true" />
                    <span>{bi(`Thư viện mẫu (${samples.length})`, `Sample Library (${samples.length})`)}</span>
                  </button>
                )}
                {activeSample && selectedId !== 'user-upload' && (
                  <a
                    href={expensesApi.downloadDemoSampleUrl(activeSample.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/14 bg-white/[0.04] px-3 text-[12px] font-medium text-[#cfe2d8] no-underline hover:border-white/25 hover:text-white"
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                    <span>{bi('Tải mẫu đang xem', 'Download sample')}</span>
                  </a>
                )}
              </div>
            </div>

            {isNonFeaturedActive && activeSample && (
              <div
                data-testid="demo-active-library-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2ec4d6]/38 bg-[#0b2a33]/85 px-3 py-2 text-[12.5px] text-[#daf8fb]"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <FolderOpen className="size-3.5 shrink-0 text-[#7ce4ee]" aria-hidden="true" />
                  <span className="truncate">
                    {bi('Đang mở từ Thư viện:', 'Active from Library:')}{' '}
                    <strong className="font-semibold text-white">
                      {getDemoSampleCopy(activeSample, locale).title}
                    </strong>
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setLibraryOpen(true)}
                  className="shrink-0 cursor-pointer text-[12px] font-semibold text-[#7ce4ee] underline-offset-2 hover:underline"
                >
                  {bi('Đổi mẫu khác', 'Browse library')}
                </button>
              </div>
            )}

            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_310px]">
              {loading ? (
                <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 xl:grid-cols-4">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div key={idx} className="skeleton-shimmer h-14 min-w-[205px] shrink-0 rounded-xl sm:min-w-0" />
                  ))}
                </div>
              ) : (
                <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto overscroll-x-contain pb-1 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 xl:grid-cols-4">
                  {featuredSamples.map(sample => {
                    const cat = CATEGORY_META[sample.category];
                    const copy = getDemoSampleCopy(sample, locale);
                    const isSelected = activeSample?.id === sample.id && selectedId !== 'user-upload';
                    const isRunning = runningId === sample.id;
                    return (
                      <button
                        key={sample.id}
                        type="button"
                        disabled={runningId !== null}
                        onClick={() => void handleEvaluate(sample.id)}
                        className={cn(
                          'relative flex w-[250px] min-w-[250px] shrink-0 snap-start cursor-pointer flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-60 sm:w-auto sm:min-w-0 sm:shrink',
                          isSelected
                            ? 'border-[#2ec4d6]/65 bg-[#2ec4d6]/12 text-white'
                            : 'border-white/12 bg-white/[0.03] text-[#d7edf0] hover:border-white/25 hover:bg-white/[0.07]',
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold">
                            {isRunning ? (
                              <Loader2 className="size-3.5 animate-spin text-[#7ce4ee]" aria-hidden="true" />
                            ) : (
                              <SampleIcon mimeType={sample.mimeType} />
                            )}
                            <span>{formatLabel(sample.mimeType)}</span>
                          </span>
                          <span className={cn('rounded-full border px-1.5 py-0.5 text-[10px] font-medium', cat.className)}>
                            {locale === 'en' ? cat.labelEn : cat.labelVi}
                          </span>
                        </div>
                        <span className="line-clamp-1 w-full text-[12.5px] font-semibold">
                          {copy.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <FileDropzone
                compact
                darkSurface
                data-testid="demo-upload-dropzone"
                file={uploadedFile}
                loading={runningId === 'user-upload'}
                onFileSelect={file => void handleUserUpload(file)}
                onClear={() => {
                  setUploadedFile(null);
                  if (samples[0]) setSelectedId(samples[0].id);
                }}
                onError={msg => onNotice?.(msg)}
                title={bi('Kéo thả hóa đơn thật (XML / PDF / Ảnh)', 'Drop your own invoice (XML/PDF/Img)')}
                subtitle={bi('Quét trong bộ nhớ — không lưu trữ', 'Ephemeral scan — never stored')}
                className="min-h-[60px] border-white/20 bg-white/[0.04] px-3 py-2 text-[#f4fafb] hover:border-[#2ec4d6]/60 hover:bg-white/[0.08]"
              />
            </div>

            {slowInitial && <SlowLoadingNotice visible={slowInitial} onRetry={() => void loadSamples(true)} />}
            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[#ff9da1]/35 bg-[#49252a]/75 p-3 text-[13px] text-[#ffd2d6]"
              >
                {error}
              </div>
            )}
          </div>

          {/* 52% / 48% Interactive Scan Workbench with 2-way Bezier Connectors */}
          {(() => {
            const activeTone: ScanFieldTone = (() => {
              if (!activeField || !result) return 'ok';
              if (result.mismatchReasons.some(r => r.field === activeField)) return 'mismatch';
              const conf = result.fieldConfidences?.[activeField];
              if (typeof conf === 'number' && conf < 0.85) return 'lowConf';
              return 'ok';
            })();
            const fieldTones: Record<string, ScanFieldTone> = {};
            if (result) {
              for (const k of [
                'invoiceNumber',
                'invoiceSeries',
                'issueDate',
                'sellerTaxCode',
                'buyerTaxCode',
                'subtotalVnd',
                'vatAmountVnd',
                'totalVnd',
              ]) {
                const isMismatch = result.mismatchReasons.some(r => r.field === k);
                const conf = result.fieldConfidences?.[k];
                fieldTones[k] = isMismatch
                  ? 'mismatch'
                  : typeof conf === 'number' && conf < 0.85
                    ? 'lowConf'
                    : 'ok';
              }
            }
            const viewerFilename = uploadedFile && selectedId === 'user-upload'
              ? uploadedFile.name
              : result?.sample.filename ?? activeSample?.filename ?? '';
            const viewerMime = uploadedFile && selectedId === 'user-upload'
              ? uploadedFile.type || 'application/octet-stream'
              : result?.sample.mimeType ?? activeSample?.mimeType ?? 'application/xml';
            const viewerUrl =
              selectedId !== 'user-upload' && (result?.sample.id ?? activeSample?.id)
                ? expensesApi.downloadDemoSampleUrl((result?.sample.id ?? activeSample?.id)!)
                : undefined;

            return (
              <div
                ref={labWorkbenchRef}
                className="relative grid gap-5 lg:grid-cols-[52%_minmax(0,1fr)]"
              >
                <FieldConnectorOverlay
                  containerRef={labWorkbenchRef}
                  activeField={activeField}
                  tone={activeTone}
                  getDocAnchor={getLabDocAnchor}
                  getFieldAnchor={getLabFieldAnchor}
                  revision={viewportRev}
                />

                {/* Left (52%): Interactive Document Scan Viewer */}
                <div
                  data-theme="dark"
                  className="relative z-10 min-w-0 rounded-2xl border border-white/10 bg-[#061317] p-3 text-foreground"
                >
                  {viewerFilename ? (
                    <DocumentScanViewer
                      darkSurface
                      filename={viewerFilename}
                      mimeType={viewerMime}
                      fileUrl={viewerUrl}
                      localFile={selectedId === 'user-upload' ? uploadedFile : null}
                      extractedFields={result?.extractedFields ?? null}
                      sellerName={result?.sellerName ?? null}
                      buyerName={result?.buyerName ?? null}
                      sellerBankAccount={result?.sellerBankAccount ?? null}
                      sellerBankName={result?.sellerBankName ?? null}
                      discountVnd={result?.discountVnd ?? 0}
                      feeVnd={result?.feeVnd ?? 0}
                      warnings={result?.warnings ?? []}
                      onForceDeepScan={() => void handleForceDeepScan()}
                      deepScanning={deepScanning}
                      templateCode={result?.templateCode}
                      taxAuthorityCode={result?.taxAuthorityCode}
                      vendorName={activeSample ? getDemoSampleCopy(activeSample, locale).title : undefined}
                      organizationName="Verune Enterprise"
                      hasDigitalSignature={result?.hasDigitalSignature}
                      signatureValid={result?.signatureValid}
                      signatureDetails={result?.signatureDetails}
                      lineItems={result?.lineItems}
                      boundingBoxes={result?.boundingBoxes ?? []}
                      fieldConfidences={result?.fieldConfidences ?? {}}
                      fieldTones={fieldTones}
                      activeField={activeField}
                      pinnedField={pinnedField}
                      onHoverField={setHoveredField}
                      onSelectField={handleSelectLabDocField}
                      showOverlays={showScanOverlays}
                      onToggleOverlays={() => setShowScanOverlays(v => !v)}
                      registerDocAnchor={registerLabDocAnchor}
                      onViewportChange={bumpLabViewport}
                      scanNonce={scanNonce}
                    />
                  ) : (
                    <div className="flex h-[360px] flex-col items-center justify-center gap-2 text-center text-xs text-[#9cbac1]">
                      <FlaskConical className="size-8 text-[#7ce4ee]" aria-hidden="true" />
                      <span>{bi('Chọn 1 mẫu hóa đơn phía trên để bắt đầu quét.', 'Select a sample invoice above to start scanning.')}</span>
                    </div>
                  )}
                </div>

                {/* Right (48%): Extracted 8 Fields + Fraud Shield */}
                <div className="relative z-10 flex min-w-0 flex-col">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="size-4.5 text-[#7ce4ee]" aria-hidden="true" />
                      <h3 className="m-0 text-[15.5px] font-semibold tracking-tight text-[#f8f7f2]">
                        {bi('8 trường trích xuất & Fraud Shield', '8 Extracted Fields & Fraud Shield')}
                      </h3>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {result?.taxAuthorityCode && (
                        <span className="rounded-full border border-[#89ddb4]/35 bg-[#143528]/80 px-2.5 py-0.5 font-mono text-[11px] text-[#9ee7c3]">
                          MCCQT
                        </span>
                      )}
                      {result && (
                        <span className="rounded-full border border-white/14 bg-white/[0.05] px-2.5 py-0.5 font-mono text-[11.5px] text-[#d3b77a]">
                          {result.extractionProvider}
                        </span>
                      )}
                    </div>
                  </div>

                  {slowEval && (
                    <div className="mb-3">
                      <SlowLoadingNotice visible={slowEval} />
                    </div>
                  )}

                  <AnimatePresence mode="wait" initial={false}>
                    {runningId ? (
                      <m.div
                        key="eval-loading"
                        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
                        transition={LAB_SPRING}
                        className="my-auto space-y-4 py-8"
                        role="status"
                        aria-live="polite"
                      >
                        <div className="flex items-center justify-center gap-2.5 text-[14px] font-medium text-[#7ce4ee]">
                          <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                          <span>
                            {bi(
                              'Đang trích xuất 8 trường NĐ123 & quét 5 luật Fraud Shield…',
                              'Extracting 8 Decree 123 fields & scanning 5 Fraud Shield rules…',
                            )}
                          </span>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {Array.from({ length: 8 }).map((_, i) => (
                            <div key={i} className="skeleton-shimmer h-14 rounded-xl" />
                          ))}
                        </div>
                      </m.div>
                    ) : result ? (
                      <m.div
                        key={`eval-${result.sample.id}-${result.sample.filename}`}
                        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
                        transition={LAB_SPRING}
                        className="space-y-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/12 bg-white/[0.04] px-3.5 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-[13.5px] font-semibold text-[#f8f7f2]">
                              {getDemoSampleCopy(result.sample, locale).title}
                            </div>
                            <div className="font-mono text-[11.5px] text-[#9eb6aa]">{result.sample.filename}</div>
                          </div>
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-semibold',
                              result.matchStatus === 'matched' && result.fraudFindings.length === 0
                                ? 'border-[#89ddb4]/40 bg-[#143528] text-[#9ee7c3]'
                                : 'border-[#ff9da1]/40 bg-[#49252a] text-[#ffadb4]',
                            )}
                          >
                            {result.matchStatus === 'matched' && result.fraudFindings.length === 0 ? (
                              <CheckCircle2 className="size-3.5" aria-hidden="true" />
                            ) : (
                              <ShieldAlert className="size-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {result.fraudFindings.length > 0
                                ? bi(`${result.fraudFindings.length} cảnh báo Fraud`, `${result.fraudFindings.length} Fraud alerts`)
                                : result.matchStatus === 'matched'
                                  ? bi('Khớp 8/8 trường', '8/8 matched')
                                  : bi(`Lệch ${result.mismatchReasons.length} trường`, `${result.mismatchReasons.length} variances`)}
                            </span>
                          </span>
                        </div>

                        {/* 8 Interactive Field Cards with 2-way Bezier hover/pin */}
                        <div className="grid gap-2 sm:grid-cols-2">
                          {[
                            { key: 'invoiceNumber', label: bi('Số hóa đơn', 'Invoice No.'), value: result.extractedFields.invoiceNumber || '—' },
                            { key: 'invoiceSeries', label: bi('Ký hiệu hóa đơn', 'Series'), value: result.extractedFields.invoiceSeries || '—' },
                            { key: 'issueDate', label: bi('Ngày lập', 'Issue Date'), value: result.extractedFields.issueDate ? formatDateVi(result.extractedFields.issueDate, locale) : '—' },
                            { key: 'sellerTaxCode', label: bi('MST bên bán', 'Seller Tax ID'), value: result.extractedFields.sellerTaxCode || '—' },
                            { key: 'buyerTaxCode', label: bi('MST bên mua', 'Buyer Tax ID'), value: result.extractedFields.buyerTaxCode || '—' },
                            { key: 'subtotalVnd', label: bi('Tiền trước thuế', 'Subtotal'), value: formatVnd(result.extractedFields.subtotalVnd, locale) },
                            { key: 'vatAmountVnd', label: bi('Thuế GTGT', 'VAT Amount'), value: formatVnd(result.extractedFields.vatAmountVnd, locale) },
                            { key: 'totalVnd', label: bi('Tổng thanh toán', 'Grand Total'), value: formatVnd(result.extractedFields.totalVnd, locale) },
                          ].map(row => {
                            const conf = result.fieldConfidences?.[row.key];
                            const confPct = typeof conf === 'number' ? Math.round(conf * 100) : null;
                            const isCardActive = activeField === row.key;
                            const tone = fieldTones[row.key] ?? 'ok';
                            return (
                              <button
                                key={row.key}
                                ref={el => {
                                  if (el) labFieldAnchorsRef.current.set(row.key, el);
                                  else labFieldAnchorsRef.current.delete(row.key);
                                }}
                                type="button"
                                data-testid={`demo-field-card-${row.key}`}
                                onMouseEnter={() => setHoveredField(row.key)}
                                onMouseLeave={() => setHoveredField(curr => (curr === row.key ? null : curr))}
                                onClick={() => {
                                  setPinnedField(curr => {
                                    const next = curr === row.key ? null : row.key;
                                    if (next && typeof window !== 'undefined' && window.innerWidth < 1024) {
                                      const anchor = getLabDocAnchor(next);
                                      anchor?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    }
                                    return next;
                                  });
                                }}
                                className={cn(
                                  'cursor-pointer rounded-xl border px-3 py-2 text-left transition-colors',
                                  isCardActive
                                    ? tone === 'mismatch'
                                      ? 'border-[#f43f5e]/80 bg-[#f43f5e]/15'
                                      : tone === 'lowConf'
                                        ? 'border-[#f59e0b]/80 bg-[#f59e0b]/15'
                                        : 'border-[#2ec4d6]/80 bg-[#2ec4d6]/16'
                                    : 'border-white/10 bg-white/[0.035] hover:border-white/25',
                                )}
                              >
                                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#9bb3a7]">
                                  <span>{row.label}</span>
                                  {confPct !== null && (
                                    <span
                                      className={cn(
                                        'rounded px-1.5 py-0.5 font-mono text-[10.5px]',
                                        confPct >= 85
                                          ? 'bg-[#143528]/80 text-[#9ee7c3]'
                                          : 'bg-[#3c2d17]/80 text-[#ffce86]',
                                      )}
                                    >
                                      {confPct}%
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[13px] font-semibold text-[#f4faf6] tabular-nums">
                                  {row.value}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        {result.lineItems && result.lineItems.length > 0 && (
                          <div className="rounded-2xl border border-white/12 bg-white/[0.03] p-3">
                            <div className="mb-1.5 text-[12px] font-semibold text-[#d7edf0]">
                              {bi(`Chi tiết hàng hóa (${result.lineItems.length} dòng)`, `Line Items (${result.lineItems.length})`)}
                            </div>
                            <div className="divide-y divide-white/10 text-[12px]">
                              {result.lineItems.slice(0, 4).map(item => (
                                <div key={item.lineNo} className="flex items-center justify-between gap-2 py-1">
                                  <span className="truncate text-[#e6f4f7]">
                                    {item.lineNo}. {item.description} ({item.quantity} {item.unit})
                                  </span>
                                  <span className="shrink-0 font-mono text-[#7ce4ee] tabular-nums">
                                    {formatVnd(item.lineTotalVnd, locale)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {result.mismatchReasons.length > 0 && (
                          <div className="space-y-1.5 rounded-2xl border border-[#d3b77a]/35 bg-[#3c2d17]/45 p-3.5">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ffce86]">
                              <AlertTriangle className="size-4" aria-hidden="true" />
                              <span>{bi('Điểm lệch dữ liệu', 'Data Variances')} ({result.mismatchReasons.length})</span>
                            </div>
                            <ul className="m-0 list-disc space-y-1 pl-5 text-[12.5px] text-[#f4dfc0]">
                              {result.mismatchReasons.map((reason, idx) => (
                                <li key={`${reason.code}-${idx}`}>{getMismatchReasonMessage(reason, locale)}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {result.fraudFindings.length > 0 && (
                          <div className="space-y-1.5 rounded-2xl border border-[#ff9da1]/35 bg-[#49252a]/55 p-3.5">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ffadb4]">
                              <ShieldAlert className="size-4" aria-hidden="true" />
                              <span>{bi('Cảnh báo Fraud Shield', 'Fraud Shield Alerts')} ({result.fraudFindings.length})</span>
                            </div>
                            <div className="space-y-1.5">
                              {result.fraudFindings.map((flag, idx) => (
                                <div
                                  key={`${flag.code}-${idx}`}
                                  className="rounded-xl border border-white/10 bg-[#07161a]/75 px-3 py-2 text-[12.5px]"
                                >
                                  <div className="flex items-center justify-between gap-2 font-semibold text-[#ffd2d6]">
                                    <span>{locale === 'en' ? getFraudCodeLabel(flag.code, locale) : flag.titleVi}</span>
                                    <span className="font-mono text-[10.5px] uppercase text-[#ffadb4]">{flag.severity}</span>
                                  </div>
                                  <p className="m-0 mt-0.5 text-[#d8b8bc]">{getFraudFlagMessage(flag, locale)}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </m.div>
                    ) : (
                      <m.div
                        key="eval-empty"
                        initial={prefersReducedMotion ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        className="my-auto flex flex-col items-center justify-center gap-3 py-10 text-center"
                      >
                        <div className="grid size-14 place-items-center rounded-2xl border border-white/12 bg-white/[0.04] text-[#7ce4ee]">
                          <FlaskConical className="size-6" aria-hidden="true" />
                        </div>
                        <div className="max-w-sm space-y-1">
                          <p className="m-0 text-[15px] font-semibold text-[#f6fafb]">
                            {bi('Sẵn sàng quét OCR & nối dây Bezier 2 chiều', 'Ready for OCR Scan & 2-Way Bezier Trace')}
                          </p>
                          <p className="m-0 text-[13px] leading-relaxed text-[#9cbac1]">
                            <span className="hidden lg:inline">
                              {bi(
                                'Bấm nút bên dưới để chạy thử mẫu PDF lệch tiền và di chuột lên từng trường để xem dây nối chỉ thẳng vào chứng từ.',
                                'Click below to scan a sample invoice and hover any field to trace its source location on the document.',
                              )}
                            </span>
                            <span className="lg:hidden">
                              {bi(
                                'Chạm nút bên dưới để quét thử hóa đơn mẫu và chạm từng trường để xem vùng đánh dấu trên chứng từ phía trên.',
                                'Tap below to scan a sample invoice and tap any field to highlight its box on the document above.',
                              )}
                            </span>
                          </p>
                        </div>
                        {activeSample && (
                          <button
                            type="button"
                            onClick={() => void handleEvaluate(activeSample.id)}
                            className="mt-1 inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-[#2ec4d6] px-5 text-[13.5px] font-semibold text-[#052026] transition-[background-color,transform] hover:bg-[#4dd2e2] active:scale-[0.985]"
                          >
                            <Play className="size-3.5" aria-hidden="true" />
                            <span>{bi('Chạy thử mẫu đầu tiên', 'Run first sample')}</span>
                          </button>
                        )}
                      </m.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            );
          })()}
        </section>
      </main>

      <SampleLibraryModal
        open={libraryOpen}
        samples={samples}
        activeSampleId={activeSample?.id ?? null}
        evaluatingId={runningId}
        onClose={() => setLibraryOpen(false)}
        onEvaluateSample={sampleId => void handleEvaluate(sampleId)}
        onNotice={onNotice}
        returnFocusRef={libraryBtnRef}
      />
    </div>
  );
}
