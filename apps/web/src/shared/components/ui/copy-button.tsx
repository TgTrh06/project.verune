import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '../../lib/cn';

export function CopyButton({
  value,
  label = 'Sao chép',
  copiedLabel = 'Đã sao chép',
  compact = false,
  className,
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  compact?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored gracefully in non-secure test contexts.
    }
  };

  return (
    <button
      type="button"
      onClick={e => void handleCopy(e)}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md border border-border bg-card text-[11px] font-medium transition-colors hover:bg-muted focus-visible:outline-none',
        compact ? 'min-h-[28px] min-w-[28px] p-1.5 sm:min-h-0 sm:min-w-0 sm:px-1.5 sm:py-1' : 'min-h-[32px] px-2.5 py-1 sm:min-h-0 sm:px-2',
        copied ? 'border-emerald/40 bg-emerald-soft text-emerald' : 'text-muted-foreground hover:text-foreground',
        className,
      )}
    >
      {copied ? (
        <Check className="size-3 shrink-0" aria-hidden="true" />
      ) : (
        <Copy className="size-3 shrink-0" aria-hidden="true" />
      )}
      {!compact && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}
