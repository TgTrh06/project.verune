import type { ReactNode } from 'react';
import { StaticIcon, type StaticIconName } from './icons/StaticIcons';
import { cn } from '../lib/cn';

/**
 * Persistent page header bar: keeps a steady height and crisp border-b across routes
 * so navigation never causes horizontal dividers to jump or flicker, while title and
 * actions cross-fade smoothly inside.
 */
export function WorkspaceHeader({
  icon,
  title,
  subtitle,
  headingId,
  badge,
  actions,
  className,
}: {
  icon?: StaticIconName;
  title: string;
  subtitle?: string;
  headingId?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-[64px] shrink-0 flex-col items-stretch justify-between gap-2.5 border-b border-border bg-background px-3.5 py-3 sm:min-h-[72px] sm:gap-3 sm:px-6 sm:py-3.5 lg:flex-row lg:items-center',
        className,
      )}
    >
      <div className="header-content-enter min-w-0 lg:flex-1">
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          {icon && <StaticIcon name={icon} size={18} className="shrink-0 text-muted-foreground" />}
          <h1 id={headingId} className="m-0 min-w-0 break-words text-[17px] leading-tight font-semibold tracking-tight text-foreground sm:text-xl">
            {title}
          </h1>
          {badge}
        </div>
        {subtitle && <p className="m-0 mt-1 text-[12.5px] leading-snug text-muted-foreground sm:text-[13.5px]">{subtitle}</p>}
      </div>

      {actions && (
        <div className="header-content-enter flex w-full shrink-0 flex-wrap items-center justify-end gap-2 lg:w-auto">
          {actions}
        </div>
      )}
    </div>
  );
}
