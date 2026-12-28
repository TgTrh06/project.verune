import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Menu } from 'lucide-react';
import { expensesApi } from '../shared/api/expenses';
import { isViewCacheFresh, readViewCache, writeViewCache } from '../shared/api/viewCache';
import type { AuthSession } from '../shared/auth/auth';
import { ToastViewport } from '../shared/components/toast/ToastViewport';
import { TooltipProvider } from '../shared/components/ui/tooltip';
import { useI18n } from '../shared/i18n';
import { cn } from '../shared/lib/cn';
import { ThemeToggle } from '../shared/theme/ThemeSelect';
import type { AppRoute } from '../shared/types/domain';
import { CommandPalette } from './CommandPalette';
import { AppSidebar, type SidebarBadges } from './navigation/AppSidebar';
import { useSidebarState } from './navigation/useSidebarState';
import { NotificationBell } from './NotificationBell';
import {
  getMobileBottomNavItems,
  getMobileNavItemLabel,
  getNavigationItemsForRole,
  getNavItemGroup,
  getNavItemLabel,
  isNavItemActive,
} from './router';
import { UserMenuPopover } from './UserMenuPopover';

export function AppLayout({
  route,
  session,
  detailLabel,
  onNavigate,
  onPrefetch,
  onLogout,
  children,
}: {
  route: AppRoute;
  session: AuthSession;
  detailLabel?: string;
  onNavigate: (hash: string) => void;
  onPrefetch?: (hash: string) => void;
  onLogout: () => void;
  children: ReactNode;
}) {
  const main = useRef<HTMLElement>(null);
  const { locale, bi } = useI18n();
  const [importantUnread, setImportantUnread] = useState(0);
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const [badges, setBadges] = useState<SidebarBadges>(() => {
    return readViewCache<SidebarBadges>(cacheOwner, 'sidebar-counts') ?? {};
  });
  const { compact, toggle, mobileOpen, setMobileOpen } = useSidebarState(session, route.id);
  const items = getNavigationItemsForRole(session.role);
  const current = items.find(item => isNavItemActive(item, route)) ?? items[0];
  const currentLabel = getNavItemLabel(current, locale);
  const section = getNavItemGroup(current, locale) ?? bi('Tài khoản', 'Account');
  const title = route.id ? detailLabel ?? bi('Chi tiết khoản chi phí', 'Expense Details') : currentLabel;
  const mobileBottomItems = getMobileBottomNavItems(session.role);
  const leavingMenu = useRef(false);

  const refreshSidebarCounts = useCallback(
    async (force = false, signal?: AbortSignal) => {
      if (!force && isViewCacheFresh(cacheOwner, 'sidebar-counts', 20_000)) {
        const cached = readViewCache<SidebarBadges>(cacheOwner, 'sidebar-counts');
        if (cached) setBadges(cached);
        return;
      }
      try {
        const counts = await expensesApi.getSidebarCounts(signal);
        if (signal?.aborted) return;
        const next: SidebarBadges = {
          reviewQueue: counts.reviewQueueCount,
          fraudAlerts: counts.fraudAlertCount,
          vendorActions: counts.vendorActionCount,
          notifications: counts.unreadNotifications,
        };
        writeViewCache(cacheOwner, 'sidebar-counts', next);
        setBadges(next);
      } catch {
        // Quietly ignore transient or aborted count refresh failure.
      }
    },
    [cacheOwner],
  );

  const handleUnreadChange = useCallback((count: number) => {
    setBadges(prev => (prev.notifications === count ? prev : { ...prev, notifications: count }));
  }, []);

  const handleBellActivity = useCallback(() => {
    void refreshSidebarCounts(true);
  }, [refreshSidebarCounts]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshSidebarCounts(false, controller.signal);
    return () => controller.abort();
  }, [route.view, route.id, refreshSidebarCounts]);

  useEffect(() => {
    if (mobileOpen) leavingMenu.current = true;
    setMobileOpen(false);
    main.current?.scrollTo({ top: 0 });
    main.current?.focus();
  }, [route.view, route.section, route.id, setMobileOpen]);

  useEffect(() => {
    document.title = importantUnread > 0 ? `(${importantUnread}) ${title} · Verune` : `${title} · Verune`;
  }, [title, importantUnread]);

  return (
    <TooltipProvider delayDuration={180}>
    <div className="shell-enter flex h-svh w-full overflow-hidden bg-sidebar text-foreground">
      <a
        href="#main-content"
        className="fixed -top-28 left-4 z-[90] rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground shadow-sm focus:top-3"
        onClick={event => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        {bi('Đến nội dung chính', 'Skip to main content')}
      </a>

      <aside
        data-testid="portal-sidebar"
        data-collapsed={compact}
        aria-label={bi('Điều hướng Verune', 'Verune navigation')}
        className={cn(
          'no-print hidden h-svh shrink-0 flex-col overflow-y-auto bg-sidebar transition-[width] duration-200 lg:flex',
          compact ? 'w-16' : 'w-[240px]',
        )}
      >
        <AppSidebar
          route={route}
          session={session}
          items={items}
          compact={compact}
          badges={badges}
          toggle={toggle}
          navigate={onNavigate}
          onPrefetch={onPrefetch}
        />
      </aside>

      {/* Square UI Mainline Inset Canvas Wrapper — Outer frame & borders remain 100% locked */}
      <div className="flex h-svh min-w-0 flex-1 overflow-hidden lg:p-2">
        <div
          className={cn(
            'flex h-full w-full min-w-0 flex-col overflow-hidden bg-background text-foreground lg:rounded-xl lg:border lg:border-border/90 lg:shadow-sm',
            'max-md:pb-[calc(4.25rem+env(safe-area-inset-bottom))]',
          )}
        >
          <header className="no-print flex h-13 shrink-0 items-center justify-between gap-1.5 border-b border-border bg-background px-2.5 sm:gap-2 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5">
              <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
                <Dialog.Trigger asChild>
                  <button
                    type="button"
                    aria-label={bi('Mở menu điều hướng', 'Open navigation menu')}
                    className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
                  >
                    <Menu size={18} />
                  </button>
                </Dialog.Trigger>
                <Dialog.Portal>
                  <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/45" />
                  <Dialog.Content
                    aria-describedby={undefined}
                    onCloseAutoFocus={event => {
                      if (leavingMenu.current || window.innerWidth >= 1024) {
                        event.preventDefault();
                        main.current?.focus();
                      }
                      leavingMenu.current = false;
                    }}
                    className="fixed inset-y-0 left-0 z-[75] flex w-[min(272px,88vw)] flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar shadow-xl motion-safe:animate-menu-in"
                  >
                    <Dialog.Title className="sr-only">
                      {bi('Menu điều hướng di động', 'Mobile navigation menu')}
                    </Dialog.Title>
                    <AppSidebar
                      route={route}
                      session={session}
                      items={items}
                      mobile
                      compact={false}
                      badges={badges}
                      toggle={() => setMobileOpen(false)}
                      onPrefetch={onPrefetch}
                      navigate={hash => {
                        leavingMenu.current = true;
                        setMobileOpen(false);
                        onNavigate(hash);
                      }}
                    />
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog.Root>

              <nav
                aria-label={bi('Đường dẫn trang', 'Breadcrumb')}
                className="flex min-w-0 items-center gap-1.5 text-[13.5px]"
              >
                {route.id ? (
                  <button
                    type="button"
                    onClick={() => onNavigate(current.hash)}
                    aria-label={bi(`Quay lại ${currentLabel}`, `Back to ${currentLabel}`)}
                    className="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                    <span className="hidden sm:inline">{currentLabel}</span>
                  </button>
                ) : (
                  <span className="hidden shrink-0 text-muted-foreground lg:inline">{section}</span>
                )}
                <ChevronRight size={13} className="hidden shrink-0 text-muted-foreground/70 lg:block" aria-hidden="true" />
                <span aria-current="page" className="truncate font-medium text-foreground" title={title}>
                  {title}
                </span>
              </nav>
            </div>

            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <CommandPalette session={session} onNavigate={onNavigate} onPrefetch={onPrefetch} />
              <NotificationBell
                onNavigate={onNavigate}
                onImportantCountChange={setImportantUnread}
                onUnreadChange={handleUnreadChange}
                onActivity={handleBellActivity}
              />
              <ThemeToggle />
              <UserMenuPopover session={session} onNavigate={onNavigate} onLogout={onLogout} />
            </div>
          </header>

          <main
            id="main-content"
            ref={main}
            tabIndex={-1}
            className="relative flex min-w-0 flex-1 flex-col overflow-y-auto focus:outline-none"
          >
            {children}
          </main>
        </div>
      </div>

      <nav
        data-testid="mobile-bottom-nav"
        aria-label={bi('Điều hướng nhanh di động', 'Mobile quick navigation')}
        style={{ gridTemplateColumns: `repeat(${Math.max(1, mobileBottomItems.length)}, minmax(0, 1fr))` }}
        className="no-print fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card/98 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_18px_rgba(12,43,48,0.06)] backdrop-blur-md md:hidden"
      >
        {mobileBottomItems.map(item => {
          const Icon = item.icon;
          const label = getMobileNavItemLabel(item, locale);
          const count = item.badgeKey ? (badges[item.badgeKey] ?? 0) : 0;
          const isDanger = item.badgeKey === 'fraudAlerts';
          const active = isNavItemActive(item, route);
          return (
            <button
              key={item.key}
              type="button"
              data-testid={`mobile-nav-${item.key}`}
              onClick={() => onNavigate(item.hash)}
              onMouseEnter={() => onPrefetch?.(item.hash)}
              aria-current={active ? 'page' : undefined}
              className="relative flex min-h-14 w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 border-t-2 border-transparent px-1 py-1.5 text-[11px] leading-tight text-muted-foreground transition-colors active:bg-muted/60 aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary"
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon size={18} aria-hidden="true" />
                {count > 0 && (
                  <span
                    className={cn(
                      'pointer-events-none absolute -top-1.5 -right-2.5 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 font-mono text-[9.5px] leading-none font-bold text-white ring-2 ring-card',
                      isDanger ? 'bg-[#d92d42]' : 'bg-primary',
                    )}
                  >
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </span>
              <span className="block w-full max-w-full truncate text-center">{label}</span>
            </button>
          );
        })}
      </nav>
      <ToastViewport hasMobileBottomNav={true} />
    </div>
    </TooltipProvider>
  );
}
