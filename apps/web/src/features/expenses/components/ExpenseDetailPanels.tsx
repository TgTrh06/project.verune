import type { FormEvent } from 'react';
import type {
  ExpenseCommentRecord,
  ExtractionJobRecord,
  InvoiceOverrideRecord,
} from '@verune/contracts';
import { History, MessageSquare, Send } from 'lucide-react';
import { Badge } from '../../../shared/components/ui/badge';
import { Button } from '../../../shared/components/ui/button';
import { Card } from '../../../shared/components/ui/card';
import { Dialog } from '../../../shared/components/ui/dialog';
import { Label } from '../../../shared/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../shared/components/ui/table';
import { Textarea } from '../../../shared/components/ui/textarea';
import { getExtractionJobStatusLabel, useI18n } from '../../../shared/i18n';
import { cn } from '../../../shared/lib/cn';
import { formatDateTimeVi, getRoleLabel } from '../../../shared/lib/format';

export function ExpenseOverrideHistoryPanel({
  history,
  open,
  onToggle,
}: {
  history: InvoiceOverrideRecord[];
  open: boolean;
  onToggle: () => void;
}) {
  const { locale, bi } = useI18n();
  if (history.length === 0) return null;

  return (
    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between text-left font-medium text-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <History className="size-3.5 text-primary" aria-hidden="true" />
          <span>
            {bi(
              `Lịch sử chỉnh sửa thủ công (${history.length})`,
              `Manual override history (${history.length})`,
            )}
          </span>
        </span>
        <span className="text-[11px] text-primary">
          {open ? bi('Thu gọn', 'Hide') : bi('Xem chi tiết', 'Inspect')}
        </span>
      </button>
      {open && (
        <ul className="mt-2 mb-0 list-none space-y-2 border-t border-border pt-2 pl-0">
          {history.map((rec, idx) => (
            <li key={idx} className="space-y-0.5 text-[11.5px]">
              <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
                <span className="font-semibold text-foreground">{rec.actorRole}</span>
                <span className="font-mono">{formatDateTimeVi(rec.at, locale)}</span>
              </div>
              {rec.reason && <div className="text-foreground">“{rec.reason}”</div>}
              <div className="font-mono text-[11px] text-muted-foreground">
                {Object.entries(rec.changes)
                  .map(([k, diff]) => `${k}: ${String(diff.before)} → ${String(diff.after)}`)
                  .join(' · ')}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ExpenseClarificationThread({
  comments,
  currentUserId,
  commentBody,
  posting,
  onChangeBody,
  onSubmit,
}: {
  comments: ExpenseCommentRecord[];
  currentUserId: string;
  commentBody: string;
  posting: boolean;
  onChangeBody: (value: string) => void;
  onSubmit: (e: FormEvent) => void;
}) {
  const { locale, bi } = useI18n();

  return (
    <Card className="p-4 sm:p-5" data-testid="clarification-thread">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="size-4 text-primary" aria-hidden="true" />
          <h3 className="m-0 text-[15px] font-semibold text-foreground">
            {bi('Trao đổi & Giải trình hóa đơn', 'Clarification Thread')}
          </h3>
          <Badge variant="secondary">{comments.length}</Badge>
        </div>
        <span className="text-[12px] text-muted-foreground">
          {bi('Thông báo tức thì tới Kế toán / NCC / Quản trị viên', 'Real-time notifications across Staff & Vendor')}
        </span>
      </div>

      {comments.length === 0 ? (
        <p className="m-0 mb-3 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-4 text-center text-[13px] text-muted-foreground">
          {bi(
            'Chưa có trao đổi nào. Hãy nhắn trực tiếp tại đây để hỏi lại NCC về chênh lệch thuế, ký hiệu hóa đơn hoặc chứng từ bổ sung.',
            'No comments yet. Message the vendor or accounting team directly regarding variances or supporting evidence.',
          )}
        </p>
      ) : (
        <div className="mb-3 max-h-72 space-y-2.5 overflow-y-auto pr-1">
          {comments.map(c => {
            const isMine = c.authorId === currentUserId;
            return (
              <div
                key={c.id}
                className={cn(
                  'rounded-xl border px-3.5 py-2.5 text-[13px]',
                  isMine ? 'border-primary/25 bg-primary/[0.06]' : 'border-border bg-muted/25',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-1.5">
                    <strong className="text-foreground">{c.authorName}</strong>
                    <Badge variant="outline" className="text-[10.5px]">
                      {getRoleLabel(c.authorRole as 'admin' | 'accountant' | 'vendor', locale)}
                    </Badge>
                  </div>
                  <span className="font-mono text-muted-foreground">
                    {formatDateTimeVi(c.createdAt, locale)}
                  </span>
                </div>
                <p className="m-0 mt-1.5 whitespace-pre-wrap text-foreground">{c.body}</p>
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1">
          <Textarea
            rows={2}
            value={commentBody}
            onChange={e => onChangeBody(e.target.value)}
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && commentBody.trim()) {
                e.preventDefault();
                onSubmit(e);
              }
            }}
            placeholder={bi(
              'Nhập nội dung trao đổi giải trình… (Ctrl + Enter để gửi nhanh)',
              'Write a clarification message… (Ctrl + Enter to send)',
            )}
            className="min-h-[60px] text-sm"
          />
        </div>
        <Button type="submit" size="sm" loading={posting} disabled={!commentBody.trim()}>
          <Send className="size-3.5" aria-hidden="true" />
          <span>{bi('Gửi trao đổi', 'Send')}</span>
        </Button>
      </form>
    </Card>
  );
}

export function ExpenseExtractionJobsPanel({
  jobs,
  isStaff,
  retryingJobId,
  onRetry,
}: {
  jobs: ExtractionJobRecord[];
  isStaff: boolean;
  retryingJobId: string | null;
  onRetry: (jobId: string) => void;
}) {
  const { locale, bi } = useI18n();
  if (jobs.length === 0) return null;

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border px-4 py-3">
        <h3 className="m-0 text-[15px] font-semibold text-foreground">
          {bi('Lịch sử tác vụ trích xuất OCR', 'OCR Extraction Job History')}
        </h3>
      </div>
      <div className="divide-y divide-border md:hidden">
        {jobs.map(job => (
          <div key={job.id} className="space-y-1.5 px-3.5 py-3 text-[12.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-semibold text-foreground">{job.id.slice(0, 8)}</span>
              <Badge
                variant={
                  job.status === 'failed'
                    ? 'destructive'
                    : job.status === 'completed'
                      ? 'success'
                      : 'secondary'
                }
              >
                {getExtractionJobStatusLabel(job.status, locale)}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-2 font-mono text-[11.5px] text-muted-foreground tabular-nums">
              <span>{bi('Lần thử:', 'Attempts:')} {job.attempts}/{job.maxAttempts}</span>
              <span>{formatDateTimeVi(job.updatedAt, locale)}</span>
            </div>
            {job.lastError && (
              <p className="m-0 break-words text-[12px] text-rose">{job.lastError}</p>
            )}
            {isStaff && job.status === 'failed' && (
              <div className="pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  loading={retryingJobId === job.id}
                  onClick={() => onRetry(job.id)}
                  className="w-full"
                >
                  {bi('Thử lại', 'Retry')}
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="hidden md:block">
        <Table embedded>
          <TableHeader>
            <TableRow>
              <TableHead>{bi('Mã Job', 'Job ID')}</TableHead>
              <TableHead>{bi('Trạng thái', 'Status')}</TableHead>
              <TableHead>{bi('Lần thử', 'Attempts')}</TableHead>
              <TableHead>{bi('Cập nhật', 'Updated')}</TableHead>
              <TableHead>{bi('Lỗi gần nhất', 'Last Error')}</TableHead>
              <TableHead className="text-right">{bi('Thao tác', 'Action')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map(job => (
              <TableRow key={job.id}>
                <TableCell className="whitespace-nowrap font-mono text-foreground">
                  {job.id.slice(0, 8)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Badge
                    variant={
                      job.status === 'failed'
                        ? 'destructive'
                        : job.status === 'completed'
                          ? 'success'
                          : 'secondary'
                    }
                  >
                    {getExtractionJobStatusLabel(job.status, locale)}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap font-mono tabular-nums">
                  {job.attempts}/{job.maxAttempts}
                </TableCell>
                <TableCell className="whitespace-nowrap font-mono text-muted-foreground tabular-nums">
                  {formatDateTimeVi(job.updatedAt, locale)}
                </TableCell>
                <TableCell className="text-rose">
                  <div className="max-w-[280px] truncate" title={job.lastError || undefined}>
                    {job.lastError || '—'}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  {isStaff && job.status === 'failed' && (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={retryingJobId === job.id}
                      onClick={() => onRetry(job.id)}
                    >
                      {bi('Thử lại', 'Retry')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

export function ExpenseLifecycleDialogs({
  reopenOpen,
  reopenReason,
  reopening,
  onChangeReopenReason,
  onCloseReopen,
  onSubmitReopen,
  cancelOpen,
  cancelReason,
  cancelling,
  onChangeCancelReason,
  onCloseCancel,
  onSubmitCancel,
}: {
  reopenOpen: boolean;
  reopenReason: string;
  reopening: boolean;
  onChangeReopenReason: (val: string) => void;
  onCloseReopen: () => void;
  onSubmitReopen: (e: FormEvent) => void;
  cancelOpen: boolean;
  cancelReason: string;
  cancelling: boolean;
  onChangeCancelReason: (val: string) => void;
  onCloseCancel: () => void;
  onSubmitCancel: (e: FormEvent) => void;
}) {
  const { bi } = useI18n();

  return (
    <>
      {reopenOpen && (
        <Dialog
          title={bi('Mở lại hồ sơ đã phê duyệt', 'Reopen Approved Expense')}
          description={bi(
            'Thao tác này mở khóa hồ sơ để rà soát lại và được niêm phong đầy đủ vào Sổ kiểm toán SHA-256.',
            'This unlocks the expense for revision and seals the reason in the SHA-256 Audit Ledger.',
          )}
          onClose={onCloseReopen}
        >
          <form onSubmit={onSubmitReopen} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="reopen-reason" className="text-xs">
                {bi('Lý do mở lại (bắt buộc, tối thiểu 3 ký tự)', 'Reopen reason (required, min 3 chars)')}
              </Label>
              <Textarea
                id="reopen-reason"
                rows={3}
                value={reopenReason}
                onChange={e => onChangeReopenReason(e.target.value)}
                placeholder={bi('VD: Phê duyệt nhầm kỳ kê khai thuế, cần nhà cung cấp điều chỉnh hóa đơn', 'e.g. Approved under wrong tax period')}
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={onCloseReopen}>
                {bi('Đóng', 'Close')}
              </Button>
              <Button type="submit" size="sm" loading={reopening} disabled={reopenReason.trim().length < 3}>
                {bi('Xác nhận mở lại', 'Confirm Reopen')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}

      {cancelOpen && (
        <Dialog
          title={bi('Hủy khoản chi phí', 'Cancel Expense')}
          description={bi(
            'Hồ sơ sẽ chuyển sang trạng thái Đã hủy và không tính vào công nợ phải trả.',
            'This expense will move to Cancelled and be excluded from accounts payable.',
          )}
          onClose={onCloseCancel}
        >
          <form onSubmit={onSubmitCancel} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="cancel-reason" className="text-xs">
                {bi('Lý do hủy (bắt buộc, tối thiểu 3 ký tự)', 'Cancellation reason (required, min 3 chars)')}
              </Label>
              <Textarea
                id="cancel-reason"
                rows={3}
                value={cancelReason}
                onChange={e => onChangeCancelReason(e.target.value)}
                placeholder={bi('VD: Hủy đơn đặt hàng theo thỏa thuận hai bên', 'e.g. Order cancelled by mutual agreement')}
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={onCloseCancel}>
                {bi('Đóng', 'Close')}
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                loading={cancelling}
                disabled={cancelReason.trim().length < 3}
              >
                {bi('Xác nhận hủy khoản chi', 'Confirm Cancel')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
