import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AccountRole, AdminUserSummary, VendorRecord } from '@verune/contracts';
import { KeyRound, Lock, Plus, RefreshCw, Search, Shield, Unlock } from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import {
  createAdminUser,
  listAdminUsers,
  resetAdminUserPassword,
  updateAdminUserRole,
  updateAdminUserStatus,
} from '../../shared/api/clients/identity';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { invalidateViewCache, isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import {
  ActiveFilterChips,
  AppSelect,
  Badge,
  Button,
  CopyButton,
  DataPagination,
  DateRangeFilter,
  Dialog,
  EmptyState,
  ErrorMessage,
  FieldError,
  FolderTabsCard,
  Input,
  Label,
  ListFilterPanel,
  RowActionMenu,
  SlowLoadingNotice,
  type ActiveFilterChip,
  type RowActionItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowsSkeleton,
  usePaginationState,
  useSlowLoading,
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { useI18n } from '../../shared/i18n';
import { cn } from '../../shared/lib/cn';
import { formatDateVi, getRoleLabel, getUserStatusLabel } from '../../shared/lib/format';
import {
  formatDateRangeLabel,
  matchesDateRange,
  readHashQuery,
  writeHashQuery,
} from '../../shared/lib/listFilters';

type UserSortKey = 'newest' | 'oldest' | 'name_asc' | 'role';
type UserStatusFilter = 'all' | 'active' | 'disabled';

export function AdminUsersPage({
  session,
  onNotice,
}: {
  session: AuthSession;
  onNotice: (text: string) => void;
}) {
  const { locale, bi } = useI18n();
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const cached = readViewCache<{ users: AdminUserSummary[]; vendors: VendorRecord[] }>(cacheOwner, 'admin-users');
  const [users, setUsers] = useState<AdminUserSummary[]>(cached?.users ?? []);
  const [vendors, setVendors] = useState<VendorRecord[]>(cached?.vendors ?? []);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const initialQuery = useMemo(() => readHashQuery('users'), []);
  const [roleFilter, setRoleFilter] = useState<AccountRole | 'all'>(() => {
    const r = initialQuery.get('role');
    return r === 'admin' || r === 'accountant' || r === 'vendor' ? r : 'all';
  });
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>(() => {
    const s = initialQuery.get('status');
    return s === 'active' || s === 'disabled' ? s : 'all';
  });
  const [vendorFilter, setVendorFilter] = useState<string>(() => initialQuery.get('vendor') ?? '');
  const [createdFrom, setCreatedFrom] = useState<string>(() => initialQuery.get('from') ?? '');
  const [createdTo, setCreatedTo] = useState<string>(() => initialQuery.get('to') ?? '');
  const [sortBy, setSortBy] = useState<UserSortKey>(() => {
    const s = initialQuery.get('sort');
    return s === 'oldest' || s === 'name_asc' || s === 'role' ? s : 'newest';
  });
  const [search, setSearch] = useState<string>(() => initialQuery.get('q') ?? '');
  const initialPage = useMemo(() => {
    const p = Number.parseInt(initialQuery.get('page') ?? '1', 10);
    return Number.isFinite(p) && p >= 1 ? p : 1;
  }, [initialQuery]);
  const tableTopRef = useRef<HTMLDivElement | null>(null);
  const slow = useSlowLoading(loading, 4000);

  // Create user modal
  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AccountRole>('accountant');
  const [vendorId, setVendorId] = useState('');
  const [createErrors, setCreateErrors] = useState<{ fullName?: string; email?: string; password?: string; vendorId?: string }>({});
  const [creating, setCreating] = useState(false);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<AdminUserSummary | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetting, setResetting] = useState(false);

  // Inline action busy state + confirmation dialogs for destructive actions
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    { kind: 'status' | 'role'; user: AdminUserSummary } | null
  >(null);

  const load = useCallback(async (background = false, signal?: AbortSignal) => {
    if (background) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [uRes, vRes] = await Promise.all([
        listAdminUsers(),
        expensesApi.listVendors(signal).catch(() => ({ vendors: [] })),
      ]);
      if (signal?.aborted) return;
      setUsers(uRes.users);
      setVendors(vRes.vendors);
      writeViewCache(cacheOwner, 'admin-users', {
        users: uRes.users,
        vendors: vRes.vendors,
      });
      if (vRes.vendors.length > 0) {
        setVendorId(prev => prev || vRes.vendors[0].id);
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      const msg = (err as Error).message || 'Không thể tải danh sách thành viên.';
      setError(msg);
      onNotice(msg);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [cacheOwner, onNotice]);

  useEffect(() => {
    if (isViewCacheFresh(cacheOwner, 'admin-users', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'admin-users')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = users.filter(u => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter !== 'all' && u.status !== statusFilter) return false;
      if (vendorFilter && u.vendorId !== vendorFilter) return false;
      if (!matchesDateRange(u.createdAt, createdFrom, createdTo)) return false;
      if (!q) return true;
      const linkedVendor = u.vendorId ? vendors.find(v => v.id === u.vendorId)?.name ?? '' : '';
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        linkedVendor.toLowerCase().includes(q)
      );
    });
    const roleRank: Record<AccountRole, number> = { admin: 0, accountant: 1, vendor: 2 };
    return [...list].sort((a, b) => {
      if (sortBy === 'oldest') return a.createdAt.localeCompare(b.createdAt);
      if (sortBy === 'name_asc') return a.fullName.localeCompare(b.fullName, locale);
      if (sortBy === 'role') {
        const diff = roleRank[a.role] - roleRank[b.role];
        return diff !== 0 ? diff : a.fullName.localeCompare(b.fullName, locale);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [users, vendors, roleFilter, statusFilter, vendorFilter, createdFrom, createdTo, search, sortBy, locale]);

  const filterResetKey = `${roleFilter}|${statusFilter}|${vendorFilter}|${createdFrom}|${createdTo}|${search}|${sortBy}`;
  const pagination = usePaginationState({
    storageKey: 'admin-users',
    defaultPageSize: 10,
    initialPage,
    totalItems: filtered.length,
    resetKey: filterResetKey,
  });

  const pagedUsers = useMemo(
    () => filtered.slice(pagination.startIndex, pagination.endIndex),
    [filtered, pagination.startIndex, pagination.endIndex],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (roleFilter !== 'all') params.set('role', roleFilter);
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (vendorFilter) params.set('vendor', vendorFilter);
    if (createdFrom) params.set('from', createdFrom);
    if (createdTo) params.set('to', createdTo);
    if (sortBy !== 'newest') params.set('sort', sortBy);
    if (search.trim()) params.set('q', search.trim());
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('users', params);
  }, [roleFilter, statusFilter, vendorFilter, createdFrom, createdTo, sortBy, search, pagination.page]);

  const vendorFilterOptions = useMemo(
    () => [
      { value: '', label: bi('Tất cả nhà cung cấp', 'All vendors') },
      ...vendors.map(v => ({ value: v.id, label: `${v.name} (${v.taxCode})` })),
    ],
    [bi, vendors],
  );

  const statusFilterOptions = useMemo(
    () => [
      { value: 'all', label: bi('Tất cả trạng thái', 'All statuses') },
      { value: 'active', label: bi('Đang hoạt động', 'Active') },
      { value: 'disabled', label: bi('Đã khóa', 'Locked') },
    ],
    [bi],
  );

  const sortOptions = useMemo(
    () => [
      { value: 'newest', label: bi('Mới tạo nhất', 'Newest first') },
      { value: 'oldest', label: bi('Cũ nhất', 'Oldest first') },
      { value: 'name_asc', label: bi('Họ tên A → Z', 'Name A → Z') },
      { value: 'role', label: bi('Theo vai trò', 'By role') },
    ],
    [bi],
  );

  const advancedFilterCount =
    (vendorFilter ? 1 : 0) +
    (createdFrom || createdTo ? 1 : 0) +
    (sortBy !== 'newest' ? 1 : 0);

  const clearAllFilters = () => {
    setRoleFilter('all');
    setStatusFilter('all');
    setVendorFilter('');
    setCreatedFrom('');
    setCreatedTo('');
    setSortBy('newest');
    setSearch('');
  };

  const activeChips: ActiveFilterChip[] = [];
  if (statusFilter !== 'all') {
    activeChips.push({
      key: 'status',
      label: `${bi('Trạng thái', 'Status')}: ${statusFilter === 'active' ? bi('Hoạt động', 'Active') : bi('Đã khóa', 'Locked')}`,
      onRemove: () => setStatusFilter('all'),
    });
  }
  if (vendorFilter) {
    const vName = vendors.find(v => v.id === vendorFilter)?.name ?? vendorFilter;
    activeChips.push({
      key: 'vendor',
      label: `${bi('NCC', 'Vendor')}: ${vName}`,
      onRemove: () => setVendorFilter(''),
    });
  }
  if (createdFrom || createdTo) {
    activeChips.push({
      key: 'created',
      label: `${bi('Ngày tạo', 'Created')}: ${formatDateRangeLabel(createdFrom, createdTo, locale)}`,
      onRemove: () => {
        setCreatedFrom('');
        setCreatedTo('');
      },
    });
  }
  if (sortBy !== 'newest') {
    const sLabel = sortOptions.find(o => o.value === sortBy)?.label ?? sortBy;
    activeChips.push({
      key: 'sort',
      label: `${bi('Sắp xếp', 'Sort')}: ${sLabel}`,
      onRemove: () => setSortBy('newest'),
    });
  }
  const hasAnyFilter = roleFilter !== 'all' || Boolean(search.trim()) || activeChips.length > 0;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const errs: { fullName?: string; email?: string; password?: string; vendorId?: string } = {};
    if (fullName.trim().length < 2) errs.fullName = 'Họ tên cần tối thiểu 2 ký tự.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Định dạng email chưa hợp lệ.';
    if (password.length < 12) errs.password = 'Mật khẩu khởi tạo cần tối thiểu 12 ký tự.';
    if (role === 'vendor' && !vendorId) errs.vendorId = 'Cần gắn tài khoản này với một nhà cung cấp.';
    setCreateErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setCreating(true);
    try {
      await createAdminUser({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        role,
        vendorId: role === 'vendor' ? vendorId : null,
      });
      invalidateViewCache(cacheOwner);
      setCreateOpen(false);
      setFullName('');
      setEmail('');
      setPassword('');
      setRole('accountant');
      setCreateErrors({});
      onNotice('Đã tạo tài khoản thành viên mới.');
      await load();
    } catch (err) {
      onNotice((err as Error).message || 'Không thể tạo tài khoản.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (user: AdminUserSummary) => {
    const nextStatus = user.status === 'active' ? 'disabled' : 'active';
    setBusyUserId(user.id);
    try {
      await updateAdminUserStatus(user.id, { status: nextStatus });
      invalidateViewCache(cacheOwner);
      onNotice(nextStatus === 'disabled' ? `Đã khóa tài khoản ${user.email}.` : `Đã mở khóa ${user.email}.`);
      await load();
    } catch (err) {
      onNotice((err as Error).message || 'Không thể cập nhật trạng thái tài khoản.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleRole = async (user: AdminUserSummary) => {
    if (user.role === 'vendor') return;
    const nextRole = user.role === 'admin' ? 'accountant' : 'admin';
    setBusyUserId(user.id);
    try {
      await updateAdminUserRole(user.id, { role: nextRole });
      invalidateViewCache(cacheOwner);
      onNotice(
        bi(
          `Đã chuyển quyền ${user.email} thành ${getRoleLabel(nextRole, locale)}.`,
          `Updated ${user.email} role to ${getRoleLabel(nextRole, locale)}.`,
        ),
      );
      await load();
    } catch (err) {
      onNotice((err as Error).message || 'Không thể đổi vai trò.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (newPassword.length < 12) {
      setResetError('Mật khẩu mới cần tối thiểu 12 ký tự.');
      return;
    }
    setResetError('');
    setResetting(true);
    try {
      await resetAdminUserPassword(resetTarget.id, { newPassword });
      onNotice(`Đã đặt lại mật khẩu và thu hồi phiên đăng nhập của ${resetTarget.email}.`);
      setResetTarget(null);
      setNewPassword('');
    } catch (err) {
      onNotice((err as Error).message || 'Không thể đặt lại mật khẩu.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="users"
        title={bi('Thành viên & Phân quyền', 'Members & Roles')}
        subtitle={bi(
          `Quản lý tài khoản nội bộ và đối tác của ${session.organizationName}`,
          `Manage internal staff and vendor accounts for ${session.organizationName}`,
        )}
        badge={
          <span className="rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
            {loading ? '…' : `${users.length} ${bi('tài khoản', 'accounts')}`}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void load(users.length > 0)} loading={loading || refreshing}>
              {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
              <span>{bi('Làm mới', 'Refresh')}</span>
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setCreateErrors({});
                setCreateOpen(true);
              }}
              data-testid="create-user-btn"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>{bi('Thêm thành viên', 'Add Member')}</span>
            </Button>
          </div>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        <div ref={tableTopRef}>
        <FolderTabsCard<'all' | 'admin' | 'accountant' | 'vendor'>
          ariaLabel={bi('Lọc theo vai trò', 'Filter by role')}
          value={roleFilter}
          onChange={setRoleFilter}
          items={[
            { value: 'all', label: bi('Tất cả', 'All') },
            { value: 'admin', label: getRoleLabel('admin', locale) },
            { value: 'accountant', label: getRoleLabel('accountant', locale) },
            { value: 'vendor', label: getRoleLabel('vendor', locale) },
          ]}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">
                      {loading ? '…' : filtered.length}
                    </strong>{' '}
                    {bi('thành viên', 'members')}
                  </span>
                  <div className="w-40">
                    <AppSelect
                      value={statusFilter}
                      onValueChange={val => setStatusFilter(val as UserStatusFilter)}
                      options={statusFilterOptions}
                      ariaLabel={bi('Lọc trạng thái tài khoản', 'Filter account status')}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-72">
                    <Input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder={bi('Tìm họ tên, email, NCC…', 'Search name, email, vendor…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={advancedFilterCount}
                    onResetAll={clearAllFilters}
                    title={bi('Lọc thành viên nâng cao', 'Advanced Member Filters')}
                  >
                    {vendors.length > 0 && (
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium text-foreground">
                          {bi('Nhà cung cấp gắn kết', 'Linked Vendor')}
                        </Label>
                        <AppSelect
                          value={vendorFilter}
                          onValueChange={setVendorFilter}
                          options={vendorFilterOptions}
                          ariaLabel={bi('Lọc theo nhà cung cấp', 'Filter by vendor')}
                          className="h-9 text-xs"
                        />
                      </div>
                    )}
                    <DateRangeFilter
                      label={bi('Ngày tạo tài khoản', 'Account Created Date')}
                      fromValue={createdFrom}
                      toValue={createdTo}
                      onChange={(f, t) => {
                        setCreatedFrom(f);
                        setCreatedTo(t);
                      }}
                      presets
                      idPrefix="users-created"
                    />
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium text-foreground">
                        {bi('Sắp xếp', 'Sort by')}
                      </Label>
                      <AppSelect
                        value={sortBy}
                        onValueChange={val => setSortBy(val as UserSortKey)}
                        options={sortOptions}
                        ariaLabel={bi('Sắp xếp danh sách thành viên', 'Sort members')}
                        className="h-9 text-xs"
                      />
                    </div>
                  </ListFilterPanel>
                </div>
              </div>
              <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} className="border-t-0 px-0 py-0 sm:px-0" />
            </div>
          }
        >
          {loading ? (
            <TableRowsSkeleton rows={5} columns={5} />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="Không có thành viên nào phù hợp"
              description="Thử đặt lại bộ lọc vai trò hoặc thêm thành viên mới vào doanh nghiệp."
              action={
                hasAnyFilter ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={clearAllFilters}
                  >
                    {bi('Xóa bộ lọc', 'Clear filters')}
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>Thêm thành viên</span>
                  </Button>
                )
              }
            />
          ) : (
            <>
              <div className="divide-y divide-border md:hidden">
                {pagedUsers.map(user => {
                  const isSelf = user.id === session.subject;
                  const busy = busyUserId === user.id;
                  const linkedVendor = user.vendorId
                    ? vendors.find(v => v.id === user.vendorId)?.name
                    : null;
                  const menuItems: RowActionItem[] = isSelf
                    ? [
                        {
                          id: 'reset-pw',
                          label: bi('Đổi mật khẩu', 'Reset password'),
                          icon: <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />,
                          disabled: busy,
                          onSelect: () => {
                            setResetTarget(user);
                            setNewPassword('');
                            setResetError('');
                          },
                        },
                      ]
                    : [
                        ...(user.role !== 'vendor'
                          ? [
                              {
                                id: 'role',
                                label:
                                  user.role === 'admin'
                                    ? bi('Chuyển Kế toán', 'Switch to Accountant')
                                    : bi('Cấp Admin', 'Grant Admin'),
                                icon: <Shield className="size-4 text-muted-foreground" aria-hidden="true" />,
                                disabled: busy,
                                onSelect: () => setConfirmAction({ kind: 'role', user }),
                              },
                            ]
                          : []),
                        {
                          id: 'reset-pw',
                          label: bi('Đổi mật khẩu', 'Reset password'),
                          icon: <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />,
                          disabled: busy,
                          onSelect: () => {
                            setResetTarget(user);
                            setNewPassword('');
                            setResetError('');
                          },
                        },
                        {
                          id: 'status',
                          label:
                            user.status === 'active'
                              ? bi('Khóa tài khoản', 'Lock account')
                              : bi('Mở khóa tài khoản', 'Unlock account'),
                          icon:
                            user.status === 'active' ? (
                              <Lock className="size-4" aria-hidden="true" />
                            ) : (
                              <Unlock className="size-4 text-emerald" aria-hidden="true" />
                            ),
                          destructive: user.status === 'active',
                          separatorBefore: true,
                          disabled: busy,
                          onSelect: () => setConfirmAction({ kind: 'status', user }),
                        },
                      ];
                  return (
                    <div key={user.id} className="space-y-2.5 px-3.5 py-3.5 text-[13px]">
                      <div className="space-y-1.5">
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
                            <span className="min-w-0 truncate">{user.fullName}</span>
                            {isSelf && (
                              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {bi('Bạn', 'You')}
                              </span>
                            )}
                          </div>
                          <RowActionMenu
                            items={menuItems}
                            label={bi(`Thao tác cho ${user.fullName}`, `Actions for ${user.fullName}`)}
                            data-testid={`user-mobile-menu-${user.id}`}
                          />
                        </div>
                        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-muted-foreground">
                          <span className="min-w-0 truncate">{user.email}</span>
                          <CopyButton value={user.email} label={`${bi('Sao chép email', 'Copy email')} ${user.email}`} compact />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={user.role === 'admin' ? 'default' : 'secondary'}>
                              {getRoleLabel(user.role, locale)}
                            </Badge>
                            <Badge variant={user.status === 'active' ? 'success' : 'destructive'}>
                              {getUserStatusLabel(user.status, locale)}
                            </Badge>
                          </div>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {formatDateVi(user.createdAt, locale)}
                          </span>
                        </div>
                      </div>
                      {linkedVendor && (
                        <div className="truncate text-[11.5px] text-muted-foreground">
                          {bi('NCC', 'Vendor')}: {linkedVendor}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
                <Table embedded>
              <TableHeader>
                <TableRow>
                  <TableHead>{bi('Thành viên', 'Member')}</TableHead>
                  <TableHead>{bi('Vai trò', 'Role')}</TableHead>
                  <TableHead>{bi('Trạng thái', 'Status')}</TableHead>
                  <TableHead>{bi('Ngày tạo', 'Created')}</TableHead>
                  <TableHead className="text-right">{bi('Thao tác', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedUsers.map(user => {
                  const isSelf = user.id === session.subject;
                  const busy = busyUserId === user.id;
                  const linkedVendor = user.vendorId
                    ? vendors.find(v => v.id === user.vendorId)?.name
                    : null;
                  const roleDisabled = busy || isSelf || user.role === 'vendor';
                  const roleTooltip = isSelf
                    ? bi(
                        'Không thể tự đổi vai trò tài khoản đang đăng nhập',
                        'Cannot change role of your own account',
                      )
                    : user.role === 'vendor'
                      ? bi(
                          'Tài khoản Nhà cung cấp không thể đổi sang vai trò nội bộ',
                          'Vendor accounts cannot switch to internal roles',
                        )
                      : bi('Chuyển đổi quyền Admin ↔ Kế toán', 'Switch Admin ↔ Accountant role');
                  const statusDisabled = busy || isSelf;
                  const statusTooltip = isSelf
                    ? bi('Không thể tự khóa tài khoản của chính bạn', 'Cannot lock your own account')
                    : user.status === 'active'
                      ? bi('Khóa tài khoản', 'Lock account')
                      : bi('Mở khóa tài khoản', 'Unlock account');
                  return (
                    <TableRow key={user.id}>
                      <TableCell>
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <span className="max-w-[240px] truncate" title={user.fullName}>
                            {user.fullName}
                          </span>
                          {isSelf && (
                            <span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {bi('Bạn', 'You')}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-muted-foreground">
                          <span>{user.email}</span>
                          <CopyButton value={user.email} label={`${bi('Sao chép email', 'Copy email')} ${user.email}`} compact />
                        </div>
                        {linkedVendor && (
                          <div className="mt-0.5 max-w-[260px] truncate text-[11px] text-muted-foreground" title={linkedVendor}>
                            {bi('NCC', 'Vendor')}: {linkedVendor}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge variant={user.role === 'admin' ? 'default' : 'secondary'}>
                          {getRoleLabel(user.role, locale)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge variant={user.status === 'active' ? 'success' : 'destructive'}>
                          {getUserStatusLabel(user.status, locale)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-muted-foreground tabular-nums">
                        {formatDateVi(user.createdAt, locale)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <div
                          className="inline-grid grid-cols-[142px_94px_98px] items-center gap-1.5"
                          data-testid={`user-desktop-actions-${user.id}`}
                        >
                          <span className="inline-flex w-full" title={roleTooltip}>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={roleDisabled}
                              onClick={() => setConfirmAction({ kind: 'role', user })}
                              className="h-8 w-full px-2 text-xs disabled:opacity-40"
                            >
                              <Shield className="size-3.5" aria-hidden="true" />
                              <span className="truncate">
                                {user.role === 'admin'
                                  ? bi('Chuyển Kế toán', 'Make Accountant')
                                  : bi('Cấp Admin', 'Grant Admin')}
                              </span>
                            </Button>
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              setResetTarget(user);
                              setNewPassword('');
                              setResetError('');
                            }}
                            title={bi('Đặt lại mật khẩu', 'Reset password')}
                            className="h-8 w-full px-2 text-xs"
                          >
                            <KeyRound className="size-3.5" aria-hidden="true" />
                            <span>{bi('Đổi MK', 'Reset PW')}</span>
                          </Button>
                          <span className="inline-flex w-full" title={statusTooltip}>
                            {user.status === 'active' ? (
                              <Button
                                size="sm"
                                variant="destructive"
                                loading={busy}
                                disabled={statusDisabled}
                                onClick={() => setConfirmAction({ kind: 'status', user })}
                                className="h-8 w-full border-rose/40 px-2 text-xs disabled:opacity-40"
                              >
                                {!busy && <Lock className="size-3.5" aria-hidden="true" />}
                                <span>{bi('Khóa', 'Lock')}</span>
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                loading={busy}
                                disabled={statusDisabled}
                                onClick={() => setConfirmAction({ kind: 'status', user })}
                                className="h-8 w-full border-emerald/40 bg-emerald-soft/60 px-2 text-xs text-emerald hover:border-emerald hover:bg-emerald-soft disabled:opacity-40"
                              >
                                {!busy && <Unlock className="size-3.5" aria-hidden="true" />}
                                <span>{bi('Mở khóa', 'Unlock')}</span>
                              </Button>
                            )}
                          </span>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
              </div>
              <DataPagination
                page={pagination.page}
                pageSize={pagination.pageSize}
                totalItems={filtered.length}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                itemLabel={bi('tài khoản', 'accounts')}
                scrollTargetRef={tableTopRef}
              />
            </>
          )}
        </FolderTabsCard>
        </div>
      </div>

      {/* Create User Modal */}
      {createOpen && (
        <Dialog
          title="Thêm tài khoản mới"
          description="Tạo tài khoản cho nhân sự nội bộ (Quản trị viên / Kế toán) hoặc đối tác Nhà cung cấp."
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-3" noValidate>
            <div className="space-y-1">
              <Label htmlFor="u-name" className="text-xs">
                Họ và tên
              </Label>
              <Input
                id="u-name"
                value={fullName}
                onChange={e => {
                  setFullName(e.target.value);
                  if (createErrors.fullName) setCreateErrors(p => ({ ...p, fullName: undefined }));
                }}
                placeholder="Nguyễn Minh Anh"
                aria-invalid={Boolean(createErrors.fullName) || undefined}
                aria-describedby={createErrors.fullName ? 'u-name-err' : undefined}
                required
              />
              <FieldError id="u-name-err" message={createErrors.fullName} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="u-email" className="text-xs">
                Email đăng nhập
              </Label>
              <Input
                id="u-email"
                type="email"
                value={email}
                onChange={e => {
                  setEmail(e.target.value);
                  if (createErrors.email) setCreateErrors(p => ({ ...p, email: undefined }));
                }}
                placeholder="ketoan@verune.vn"
                aria-invalid={Boolean(createErrors.email) || undefined}
                aria-describedby={createErrors.email ? 'u-email-err' : undefined}
                required
              />
              <FieldError id="u-email-err" message={createErrors.email} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="u-pass" className="text-xs">
                Mật khẩu khởi tạo (tối thiểu 12 ký tự)
              </Label>
              <Input
                id="u-pass"
                type="password"
                value={password}
                onChange={e => {
                  setPassword(e.target.value);
                  if (createErrors.password) setCreateErrors(p => ({ ...p, password: undefined }));
                }}
                minLength={12}
                aria-invalid={Boolean(createErrors.password) || undefined}
                aria-describedby={createErrors.password ? 'u-pass-err' : undefined}
                required
              />
              <FieldError id="u-pass-err" message={createErrors.password} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="u-role" className="text-xs">
                Vai trò
              </Label>
              <AppSelect
                id="u-role"
                value={role}
                onValueChange={val => setRole(val as AccountRole)}
                ariaLabel={bi('Vai trò thành viên', 'Member role')}
                options={[
                  {
                    value: 'accountant',
                    label: bi('Kế toán (Đối chiếu & đề xuất phê duyệt)', 'Accountant (Reconcile & propose)'),
                  },
                  {
                    value: 'admin',
                    label: bi(
                      'Quản trị viên (Phê duyệt, quản trị thành viên & audit)',
                      'Admin (Approve, manage members & audit)',
                    ),
                  },
                  {
                    value: 'vendor',
                    label: bi(
                      'Nhà cung cấp (Chỉ nộp hóa đơn cho khoản chi được giao)',
                      'Vendor (Upload invoices for assigned expenses)',
                    ),
                  },
                ]}
              />
            </div>
            {role === 'vendor' && (
              <div className="space-y-1">
                <Label htmlFor="u-vendor" className="text-xs">
                  {bi('Gắn với nhà cung cấp', 'Link to Vendor')}
                </Label>
                <AppSelect
                  id="u-vendor"
                  value={vendorId}
                  onValueChange={val => {
                    setVendorId(val);
                    if (createErrors.vendorId) setCreateErrors(p => ({ ...p, vendorId: undefined }));
                  }}
                  ariaLabel={bi('Chọn nhà cung cấp', 'Select vendor')}
                  placeholder={bi('— Chọn nhà cung cấp —', '— Select vendor —')}
                  options={[
                    { value: '', label: bi('— Chọn nhà cung cấp —', '— Select vendor —') },
                    ...vendors.map(v => ({ value: v.id, label: `${v.name} (MST: ${v.taxCode})` })),
                  ]}
                />
                <FieldError id="u-vendor-err" message={createErrors.vendorId} />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
                Hủy
              </Button>
              <Button type="submit" size="sm" loading={creating}>
                {creating ? 'Đang tạo…' : 'Tạo tài khoản'}
              </Button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <Dialog
          title="Đặt lại mật khẩu thành viên"
          description={`Đặt mật khẩu mới cho ${resetTarget.fullName} (${resetTarget.email}). Các phiên đăng nhập cũ sẽ tự động bị đăng xuất.`}
          onClose={() => setResetTarget(null)}
        >
          <form onSubmit={handleResetPassword} className="space-y-3" noValidate>
            <div className="space-y-1">
              <Label htmlFor="reset-pass" className="text-xs">
                Mật khẩu mới (tối thiểu 12 ký tự)
              </Label>
              <Input
                id="reset-pass"
                type="password"
                value={newPassword}
                onChange={e => {
                  setNewPassword(e.target.value);
                  if (resetError) setResetError('');
                }}
                minLength={12}
                aria-invalid={Boolean(resetError) || undefined}
                aria-describedby={resetError ? 'reset-pass-err' : undefined}
                required
              />
              <FieldError id="reset-pass-err" message={resetError} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setResetTarget(null)}>
                Hủy
              </Button>
              <Button type="submit" size="sm" loading={resetting}>
                {resetting ? 'Đang cập nhật…' : 'Xác nhận đặt lại'}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {/* Destructive Action Confirmation Dialog (Lock/Unlock or Role Switch) */}
      {confirmAction && (
        <Dialog
          title={
            confirmAction.kind === 'role'
              ? bi('Xác nhận thay đổi vai trò', 'Confirm Role Change')
              : confirmAction.user.status === 'active'
                ? bi('Xác nhận khóa tài khoản', 'Confirm Account Lock')
                : bi('Xác nhận mở khóa tài khoản', 'Confirm Account Unlock')
          }
          description={
            confirmAction.kind === 'role'
              ? bi(
                  `Chuyển quyền của ${confirmAction.user.fullName} (${confirmAction.user.email}) từ ${getRoleLabel(confirmAction.user.role, locale)} sang ${getRoleLabel(confirmAction.user.role === 'admin' ? 'accountant' : 'admin', locale)}? Thao tác sẽ được ghi vào sổ kiểm toán SHA-256.`,
                  `Switch ${confirmAction.user.fullName} (${confirmAction.user.email}) from ${getRoleLabel(confirmAction.user.role, locale)} to ${getRoleLabel(confirmAction.user.role === 'admin' ? 'accountant' : 'admin', locale)}? This will be recorded in the SHA-256 audit log.`,
                )
              : confirmAction.user.status === 'active'
                ? bi(
                    `Khóa tài khoản ${confirmAction.user.email}? Mọi phiên đăng nhập hiện tại của người dùng này sẽ bị thu hồi ngay lập tức.`,
                    `Disable ${confirmAction.user.email}? All active sessions for this user will be revoked immediately.`,
                  )
                : bi(
                    `Mở khóa tài khoản ${confirmAction.user.email} để cho phép đăng nhập trở lại?`,
                    `Re-enable ${confirmAction.user.email} so they can sign in again?`,
                  )
          }
          onClose={() => setConfirmAction(null)}
        >
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirmAction(null)}>
              {bi('Hủy', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={
                confirmAction.kind === 'status' && confirmAction.user.status === 'active'
                  ? 'destructive'
                  : 'default'
              }
              loading={busyUserId === confirmAction.user.id}
              onClick={async () => {
                const target = confirmAction;
                setConfirmAction(null);
                if (target.kind === 'role') await handleToggleRole(target.user);
                else await handleToggleStatus(target.user);
              }}
            >
              {bi('Xác nhận', 'Confirm')}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
