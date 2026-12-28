import { useCallback, useEffect, useState } from 'react';
import type { AccountRole } from '@verune/contracts';
import type { AppLocale } from '../shared/i18n';
import {
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  ClipboardCheck,
  FileSpreadsheet,
  FileUp,
  LayoutDashboard,
  ReceiptText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { AppRoute, View } from '../shared/types/domain';
import { resolveHashRoute } from './routePaths';

export type SidebarBadgeKey = 'reviewQueue' | 'fraudAlerts' | 'vendorActions' | 'notifications';

export interface NavItem {
  key: string;
  hash: string;
  view: View;
  label: string;
  labelEn: string;
  mobileLabelVi?: string;
  mobileLabelEn?: string;
  icon: LucideIcon;
  group?: string;
  groupEn?: string;
  badgeKey?: SidebarBadgeKey;
  searchKeywords?: string;
}

export function getNavItemLabel(item: NavItem, locale: AppLocale): string {
  return locale === 'en' ? item.labelEn : item.label;
}

export function getMobileNavItemLabel(item: NavItem, locale: AppLocale): string {
  return locale === 'en' ? (item.mobileLabelEn ?? item.labelEn) : (item.mobileLabelVi ?? item.label);
}

export function getNavItemGroup(item: NavItem, locale: AppLocale): string | undefined {
  return locale === 'en' ? item.groupEn : item.group;
}

const OVERVIEW_STAFF_ITEM: NavItem = {
  key: 'overview',
  hash: 'overview',
  view: 'overview',
  label: 'Tổng quan',
  labelEn: 'Overview',
  mobileLabelVi: 'Tổng quan',
  mobileLabelEn: 'Overview',
  icon: LayoutDashboard,
  group: 'Vận hành',
  groupEn: 'Operations',
  searchKeywords: 'dashboard tong quan',
};

const OVERVIEW_VENDOR_ITEM: NavItem = {
  key: 'overview',
  hash: 'overview',
  view: 'overview',
  label: 'Tổng quan',
  labelEn: 'Overview',
  mobileLabelVi: 'Tổng quan',
  mobileLabelEn: 'Overview',
  icon: LayoutDashboard,
  group: 'Đối tác',
  groupEn: 'Partner',
  searchKeywords: 'tong quan doi tac partner portal',
};

const EXPENSES_STAFF_ITEM: NavItem = {
  key: 'expenses',
  hash: 'expenses',
  view: 'expenses',
  label: 'Hóa đơn',
  labelEn: 'Invoices',
  mobileLabelVi: 'Hóa đơn',
  mobileLabelEn: 'Invoices',
  icon: ReceiptText,
  group: 'Vận hành',
  groupEn: 'Operations',
  searchKeywords: 'chi phi hoa don expenses invoices',
};

const EXPENSES_VENDOR_ITEM: NavItem = {
  key: 'expenses',
  hash: 'expenses',
  view: 'expenses',
  label: 'Khoản chi',
  labelEn: 'Expenses',
  icon: ReceiptText,
  group: 'Đối tác',
  groupEn: 'Partner',
  badgeKey: 'vendorActions',
  searchKeywords: 'chi phi duoc giao assigned expenses',
};

const REVIEW_QUEUE_ITEM: NavItem = {
  key: 'review-queue',
  hash: 'review-queue',
  view: 'review-queue',
  label: 'Rà soát',
  labelEn: 'Review',
  mobileLabelVi: 'Rà soát',
  mobileLabelEn: 'Review',
  icon: ClipboardCheck,
  group: 'Vận hành',
  groupEn: 'Operations',
  badgeKey: 'reviewQueue',
  searchKeywords: 'hang doi ra soat review queue doi chieu',
};

const FRAUD_CENTER_STAFF_ITEM: NavItem = {
  key: 'fraud-center',
  hash: 'fraud-center',
  view: 'fraud-center',
  label: 'Fraud Shield',
  labelEn: 'Fraud Shield',
  mobileLabelVi: 'Fraud',
  mobileLabelEn: 'Fraud',
  icon: ShieldAlert,
  group: 'Kiểm soát',
  groupEn: 'Controls',
  badgeKey: 'fraudAlerts',
  searchKeywords: 'trung tam fraud shield rui ro gian lan alerts',
};

const REPORTS_ITEM: NavItem = {
  key: 'reports',
  hash: 'reports',
  view: 'reports',
  label: 'Báo cáo GTGT',
  labelEn: 'VAT Reports',
  mobileLabelVi: 'Báo cáo',
  mobileLabelEn: 'Reports',
  icon: BarChart3,
  group: 'Kiểm soát',
  groupEn: 'Controls',
  searchKeywords: 'bao cao bang ke gtgt thue tt80 vat ledger ap aging',
};

const VENDOR_SUBMIT_ITEM: NavItem = {
  key: 'vendor-submit',
  hash: 'vendor-submit',
  view: 'vendor-submit',
  label: 'Nộp hóa đơn',
  labelEn: 'Quick Submit',
  mobileLabelVi: 'Nộp nhanh',
  mobileLabelEn: 'Submit',
  icon: FileUp,
  group: 'Đối tác',
  groupEn: 'Partner',
  badgeKey: 'vendorActions',
  searchKeywords: 'nop nhanh kiem tra nd123 nđ123 tai len upload xml pdf',
};

const VENDOR_STATEMENTS_ITEM: NavItem = {
  key: 'vendor-statements',
  hash: 'vendor-statements',
  view: 'vendor-statements',
  label: 'Đối soát',
  labelEn: 'Statements',
  mobileLabelVi: 'Đối soát',
  mobileLabelEn: 'Statements',
  icon: FileSpreadsheet,
  group: 'Đối tác',
  groupEn: 'Partner',
  searchKeywords: 'doi soat lich su hoa don history statements',
};

const VENDORS_ITEM: NavItem = {
  key: 'vendors',
  hash: 'vendors',
  view: 'vendors',
  label: 'Nhà cung cấp',
  labelEn: 'Vendors',
  icon: Building2,
  group: 'Quản trị',
  groupEn: 'Admin',
  searchKeywords: 'nha cung cap watchlist ncc mst',
};

const VENDORS_ACCOUNTANT_ITEM: NavItem = {
  key: 'vendors',
  hash: 'vendors',
  view: 'vendors',
  label: 'Nhà cung cấp',
  labelEn: 'Vendors',
  icon: Building2,
  group: 'Vận hành',
  groupEn: 'Operations',
  searchKeywords: 'nha cung cap watchlist ncc mst',
};

const AUDIT_ITEM: NavItem = {
  key: 'audit',
  hash: 'audit',
  view: 'audit',
  label: 'Kiểm toán',
  labelEn: 'Audit Log',
  icon: ShieldCheck,
  group: 'Quản trị',
  groupEn: 'Admin',
  searchKeywords: 'nhat ky kiem toan audit log sha256',
};

const USERS_ITEM: NavItem = {
  key: 'users',
  hash: 'users',
  view: 'users',
  label: 'Thành viên',
  labelEn: 'Members',
  icon: Users,
  group: 'Quản trị',
  groupEn: 'Admin',
  searchKeywords: 'thanh vien phan quyen users members roles',
};

const NOTIFICATIONS_ITEM: NavItem = {
  key: 'notifications',
  hash: 'notifications',
  view: 'notifications',
  label: 'Thông báo',
  labelEn: 'Notifications',
  mobileLabelVi: 'Thông báo',
  mobileLabelEn: 'Alerts',
  icon: Bell,
  badgeKey: 'notifications',
  searchKeywords: 'hop thu thong bao inbox alerts',
};

const GUIDE_ITEM: NavItem = {
  key: 'guide',
  hash: 'guide',
  view: 'guide',
  label: 'Hướng dẫn',
  labelEn: 'Guide',
  icon: BookOpen,
  searchKeywords: 'huong dan nd123 nđ123 decree 123 fraud rules',
};

const SETTINGS_ITEM: NavItem = {
  key: 'settings',
  hash: 'settings',
  view: 'settings',
  label: 'Cài đặt',
  labelEn: 'Settings',
  mobileLabelVi: 'Cài đặt',
  mobileLabelEn: 'Settings',
  icon: Settings,
  searchKeywords: 'cai dat cau hinh settings preferences security',
};

export const adminNavigationItems: NavItem[] = [
  OVERVIEW_STAFF_ITEM,
  EXPENSES_STAFF_ITEM,
  REVIEW_QUEUE_ITEM,
  FRAUD_CENTER_STAFF_ITEM,
  REPORTS_ITEM,
  VENDORS_ITEM,
  AUDIT_ITEM,
  USERS_ITEM,
  NOTIFICATIONS_ITEM,
  GUIDE_ITEM,
  SETTINGS_ITEM,
];

export const accountantNavigationItems: NavItem[] = [
  OVERVIEW_STAFF_ITEM,
  EXPENSES_STAFF_ITEM,
  REVIEW_QUEUE_ITEM,
  VENDORS_ACCOUNTANT_ITEM,
  FRAUD_CENTER_STAFF_ITEM,
  REPORTS_ITEM,
  NOTIFICATIONS_ITEM,
  GUIDE_ITEM,
  SETTINGS_ITEM,
];

export const vendorNavigationItems: NavItem[] = [
  OVERVIEW_VENDOR_ITEM,
  EXPENSES_VENDOR_ITEM,
  VENDOR_SUBMIT_ITEM,
  VENDOR_STATEMENTS_ITEM,
  NOTIFICATIONS_ITEM,
  GUIDE_ITEM,
  SETTINGS_ITEM,
];

export function getNavigationItemsForRole(role: AccountRole): NavItem[] {
  if (role === 'admin') return adminNavigationItems;
  if (role === 'accountant') return accountantNavigationItems;
  return vendorNavigationItems;
}

export function getMobileBottomNavItems(role: AccountRole): NavItem[] {
  if (role === 'admin') {
    return [
      OVERVIEW_STAFF_ITEM,
      EXPENSES_STAFF_ITEM,
      REVIEW_QUEUE_ITEM,
      FRAUD_CENTER_STAFF_ITEM,
      SETTINGS_ITEM,
    ];
  }
  if (role === 'accountant') {
    return [
      OVERVIEW_STAFF_ITEM,
      EXPENSES_STAFF_ITEM,
      REVIEW_QUEUE_ITEM,
      FRAUD_CENTER_STAFF_ITEM,
      REPORTS_ITEM,
    ];
  }
  return [
    OVERVIEW_VENDOR_ITEM,
    VENDOR_SUBMIT_ITEM,
    VENDOR_STATEMENTS_ITEM,
    NOTIFICATIONS_ITEM,
  ];
}

export function canOpenRoute(role: AccountRole, route: AppRoute): boolean {
  if (
    route.view === 'settings' ||
    route.view === 'expenses' ||
    route.view === 'overview' ||
    route.view === 'notifications' ||
    route.view === 'guide'
  ) {
    return true;
  }
  if (role === 'admin') {
    return ['review-queue', 'fraud-center', 'reports', 'vendors', 'audit', 'users'].includes(route.view);
  }
  if (role === 'accountant') {
    return ['review-queue', 'fraud-center', 'reports', 'vendors'].includes(route.view);
  }
  return ['vendor-submit', 'vendor-statements'].includes(route.view);
}

export function getDefaultHashForRole(_role?: AccountRole): string {
  return 'overview';
}

export function isNavItemActive(item: NavItem, route: AppRoute): boolean {
  return item.view === route.view;
}

const readRoute = (): AppRoute => resolveHashRoute(location.hash);

export function useHashRouter() {
  const [route, setRoute] = useState<AppRoute>(readRoute);

  useEffect(() => {
    let accepted = location.hash;
    const handleHashChange = () => {
      if (
        document.querySelector('form[data-dirty="true"]') &&
        !window.confirm('Có thay đổi chưa lưu. Bỏ thay đổi và rời trang?')
      ) {
        history.replaceState(history.state, '', accepted);
        return;
      }
      accepted = location.hash;
      document.querySelectorAll<HTMLElement>('form[data-dirty]').forEach(form => {
        form.dataset.dirty = 'false';
      });
      setRoute(readRoute());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = useCallback((next: View | string, replace = false) => {
    const clean = next.replace(/^#/, '');
    const hash = clean || 'login';
    if (replace) history.replaceState(history.state, '', '#' + hash);
    if (replace || location.hash === `#${hash}`) {
      setRoute(readRoute());
      return;
    }
    location.hash = hash;
  }, []);

  return { route, navigate };
}
