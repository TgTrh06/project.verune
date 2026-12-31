import { useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface RowActionItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  href?: string;
  target?: string;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  'data-testid'?: string;
}

export function RowActionMenu({
  items,
  label = 'Thao tác khác',
  className,
  'data-testid': testId,
}: {
  items: RowActionItem[];
  label?: string;
  className?: string;
  'data-testid'?: string;
}) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          data-testid={testId}
          onClick={e => e.stopPropagation()}
          className={cn(
            'inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border/85 bg-card/85 text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            open && 'border-primary/50 bg-primary/10 text-primary',
            className,
          )}
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-52 p-1.5"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex flex-col gap-0.5" role="menu">
          {items.map(item => {
            const cls = cn(
              'flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
              item.destructive
                ? 'text-rose hover:bg-rose-soft/60'
                : 'text-foreground hover:bg-muted',
            );
            return (
              <div
                key={item.id}
                className={cn(item.separatorBefore && 'mt-1 border-t border-border/70 pt-1')}
              >
                {item.href ? (
                  <a
                    role="menuitem"
                    href={item.href}
                    target={item.target}
                    rel={item.target === '_blank' ? 'noreferrer' : undefined}
                    data-testid={item['data-testid']}
                    onClick={e => {
                      e.stopPropagation();
                      setOpen(false);
                      item.onSelect?.();
                    }}
                    className={cn(cls, 'no-underline')}
                  >
                    {item.icon && <span className="inline-flex shrink-0">{item.icon}</span>}
                    <span className="truncate">{item.label}</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    data-testid={item['data-testid']}
                    onClick={e => {
                      e.stopPropagation();
                      setOpen(false);
                      item.onSelect?.();
                    }}
                    className={cls}
                  >
                    {item.icon && <span className="inline-flex shrink-0">{item.icon}</span>}
                    <span className="truncate">{item.label}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
