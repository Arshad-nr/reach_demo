import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  IndianRupee,
  Layers,
  QrCode,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import AdminNav from '../components/eventAdmin/AdminNav';
import { formatCsvCell } from '../utils/csvExport';
import { Modal } from '../../components/ui/Modal';
import { Badge } from '../../components/ui/Badge';
import { AlertBanner } from '../../components/ui/AlertBanner';
import {
  ADMIN_INPUT_CLS,
  ADMIN_SELECT_CLS,
  CsvReconcileDrawer,
  QrPoolDrawer,
} from '../components/workshops/WorkshopAdminDrawers';
import { WorkshopManageDrawer } from '../components/workshops/WorkshopManageDrawer';
import {
  WorkshopApiError,
  fetchAdminUpiPool,
  fetchAdminWorkshopCatalog,
  fetchAdminWorkshopOrders,
  formatPaiseToInr,
  isAbortError,
  updateAdminOrderStatusApi,
  type AdminUpiAccount,
  type AdminWorkshopCatalogItem,
  type AdminWorkshopOrder,
} from '../../services/workshopsApi';

const PAGE_LIMIT = 20;

// Hoisted singleton date formatters avoid recreating Intl objects per row render
const SHORT_DT_FMT = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const FULL_DT_FMT = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatShortDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return SHORT_DT_FMT.format(d);
}

function formatFullDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return FULL_DT_FMT.format(d).replace(/\b(am|pm)\b/g, (m) => m.toUpperCase());
}

export default function WorkshopAdminPage() {
  const { user } = useAuth();
  const isPrivileged = user?.privileged === true;

  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'danger' | 'warning';
    text: string;
  } | null>(null);

  // Slide-over drawers
  const [csvDrawerOpen, setCsvDrawerOpen] = useState(false);
  const [qrDrawerOpen, setQrDrawerOpen] = useState(false);
  const [manageDrawerOpen, setManageDrawerOpen] = useState(false);

  // Shared metadata & KPIs
  const [upiPool, setUpiPool] = useState<AdminUpiAccount[]>([]);
  const [catalog, setCatalog] = useState<AdminWorkshopCatalogItem[]>([]);
  const [poolLoading, setPoolLoading] = useState(true);
  const [pendingTotal, setPendingTotal] = useState<number | null>(null);
  const [approvedTotal, setApprovedTotal] = useState<number | null>(null);

  // Filters & paginated orders
  const [orders, setOrders] = useState<AdminWorkshopOrder[]>([]);
  const [ordersTotal, setOrdersTotal] = useState(0);
  const [ordersOffset, setOrdersOffset] = useState(0);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [upiFilter, setUpiFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [workshopFilter, setWorkshopFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mine'>(isPrivileged ? 'all' : 'mine');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Master–Detail selection
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [copiedUtr, setCopiedUtr] = useState(false);

  // Approve & Reject order confirmation modals
  const [approveTarget, setApproveTarget] = useState<AdminWorkshopOrder | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminWorkshopOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  // Abort controllers prevent stale responses overwriting fresh state
  const poolAbortRef = useRef<AbortController | null>(null);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const ordersAbortRef = useRef<AbortController | null>(null);
  const copyUtrTimerRef = useRef<number | null>(null);
  const approveInFlightRef = useRef(false);
  const rejectInFlightRef = useRef(false);

  const effectiveScope: 'all' | 'mine' = isPrivileged ? scopeFilter : 'mine';

  useEffect(() => {
    return () => {
      if (copyUtrTimerRef.current != null) window.clearTimeout(copyUtrTimerRef.current);
    };
  }, []);

  // Debounce search input & reset pagination only when search actually changed
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedSearch) return undefined;
    const id = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
      setOrdersOffset(0);
    }, 280);
    return () => window.clearTimeout(id);
  }, [searchInput, debouncedSearch]);

  const loadUpiPool = useCallback(async () => {
    poolAbortRef.current?.abort();
    const controller = new AbortController();
    poolAbortRef.current = controller;

    setPoolLoading(true);
    try {
      const poolData = await fetchAdminUpiPool(controller.signal);
      if (controller.signal.aborted) return;
      setUpiPool(poolData);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to load QR pool metadata.',
      });
    } finally {
      if (!controller.signal.aborted) setPoolLoading(false);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    try {
      const catalogData = await fetchAdminWorkshopCatalog(controller.signal);
      if (controller.signal.aborted) return;
      setCatalog(catalogData);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to load workshop catalog.',
      });
    }
  }, []);

  const loadOrders = useCallback(async () => {
    ordersAbortRef.current?.abort();
    const controller = new AbortController();
    ordersAbortRef.current = controller;

    setOrdersLoading(true);
    try {
      const res = await fetchAdminWorkshopOrders(
        {
          upi_code: upiFilter || undefined,
          status: statusFilter || undefined,
          workshop_id: workshopFilter ? Number(workshopFilter) : undefined,
          channel: channelFilter || undefined,
          scope: effectiveScope,
          q: debouncedSearch || undefined,
          limit: PAGE_LIMIT,
          offset: ordersOffset,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (res.orders.length === 0 && res.total > 0 && ordersOffset > 0) {
        const lastOffset = Math.max(0, Math.floor((res.total - 1) / PAGE_LIMIT) * PAGE_LIMIT);
        setOrdersOffset(lastOffset);
        return;
      }
      setOrders(res.orders);
      setOrdersTotal(res.total);
      if (res.summary) {
        setPendingTotal(res.summary.pending_total);
        setApprovedTotal(res.summary.approved_total);
      }
      setSelectedOrderId((prev) => {
        if (prev && res.orders.some((o) => o.id === prev)) return prev;
        return res.orders[0]?.id ?? null;
      });
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to load workshop orders.',
      });
    } finally {
      if (!controller.signal.aborted) setOrdersLoading(false);
    }
  }, [
    upiFilter,
    statusFilter,
    workshopFilter,
    channelFilter,
    effectiveScope,
    debouncedSearch,
    ordersOffset,
  ]);

  useEffect(() => {
    void loadUpiPool();
    void loadCatalog();
    return () => {
      poolAbortRef.current?.abort();
      catalogAbortRef.current?.abort();
    };
  }, [loadUpiPool, loadCatalog]);

  useEffect(() => {
    void loadOrders();
    return () => {
      ordersAbortRef.current?.abort();
    };
  }, [loadOrders]);

  const refreshAfterOrderMutation = useCallback(() => {
    void loadUpiPool();
    void loadOrders();
  }, [loadUpiPool, loadOrders]);

  useEffect(() => {
    if (!feedback || feedback.tone !== 'success') return undefined;
    const id = window.setTimeout(() => setFeedback(null), 4000);
    return () => window.clearTimeout(id);
  }, [feedback]);

  const refreshAll = useCallback(() => {
    void loadUpiPool();
    void loadCatalog();
    void loadOrders();
  }, [loadUpiPool, loadCatalog, loadOrders]);

  const handleManualRefresh = useCallback(() => {
    setFeedback(null);
    refreshAll();
  }, [refreshAll]);

  // Derived KPI metrics from pool
  const scopedPool = useMemo(() => {
    if (isPrivileged && scopeFilter === 'mine') {
      const adminId = user?.admin_id ?? user?.adminId ?? user?.id ?? null;
      const emailLower = user?.email?.toLowerCase() ?? null;
      return upiPool.filter((acc) => {
        if (adminId != null && acc.owner_admin_id != null) {
          return Number(acc.owner_admin_id) === Number(adminId);
        }
        return Boolean(emailLower && acc.owner_admin_email?.toLowerCase() === emailLower);
      });
    }
    return upiPool;
  }, [upiPool, isPrivileged, scopeFilter, user?.admin_id, user?.adminId, user?.id, user?.email]);

  const activeQrCount = useMemo(
    () => scopedPool.filter((acc) => acc.status === 'ACTIVE').length,
    [scopedPool],
  );

  const volume24hPaise = useMemo(
    () => scopedPool.reduce((sum, acc) => sum + (acc.amount_load_24h_paise || 0), 0),
    [scopedPool],
  );

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) ?? null,
    [orders, selectedOrderId],
  );

  const totalPages = Math.max(1, Math.ceil(ordersTotal / PAGE_LIMIT));
  const currentPage = Math.floor(ordersOffset / PAGE_LIMIT) + 1;

  const handleSelectOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    setCopiedUtr(false);
    setMobileInspectorOpen(true);
  };

  const handleCopyUtr = async (utr: string) => {
    try {
      await navigator.clipboard.writeText(utr);
      setCopiedUtr(true);
      if (copyUtrTimerRef.current != null) window.clearTimeout(copyUtrTimerRef.current);
      copyUtrTimerRef.current = window.setTimeout(() => setCopiedUtr(false), 1800);
    } catch {
      setFeedback({ tone: 'warning', text: 'Copy failed — select the UTR manually.' });
    }
  };

  const handleConfirmApprove = async () => {
    if (!approveTarget || approveInFlightRef.current) return;
    approveInFlightRef.current = true;
    setApproveError(null);
    setActionBusyId(approveTarget.id);
    setFeedback(null);
    try {
      await updateAdminOrderStatusApi(approveTarget.id, { status: 'APPROVED' });
      setFeedback({
        tone: 'success',
        text: `Approved ${approveTarget.pass_code} (UTR ${approveTarget.utr_number}).`,
      });
      setApproveTarget(null);
      setApproveError(null);
      refreshAfterOrderMutation();
    } catch (err) {
      if (err instanceof WorkshopApiError && err.status === 409) {
        refreshAfterOrderMutation();
      }
      setApproveError(err instanceof Error ? err.message : 'Could not approve order.');
    } finally {
      approveInFlightRef.current = false;
      setActionBusyId(null);
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget || rejectInFlightRef.current) return;
    if (rejectReason.trim().length < 3) {
      setRejectError('Enter or choose a rejection reason (at least 3 characters).');
      return;
    }
    rejectInFlightRef.current = true;
    setRejectError(null);
    setActionBusyId(rejectTarget.id);
    setFeedback(null);
    try {
      await updateAdminOrderStatusApi(rejectTarget.id, {
        status: 'REJECTED',
        rejection_reason: rejectReason.trim(),
      });
      setFeedback({
        tone: 'success',
        text: `Rejected ${rejectTarget.pass_code}. UTR can now be resubmitted cleanly.`,
      });
      setRejectTarget(null);
      setRejectReason('');
      setRejectError(null);
      refreshAfterOrderMutation();
    } catch (err) {
      if (err instanceof WorkshopApiError && err.status === 409) {
        refreshAfterOrderMutation();
      }
      const msg = err instanceof Error ? err.message : 'Could not reject order.';
      setRejectError(msg);
    } finally {
      rejectInFlightRef.current = false;
      setActionBusyId(null);
    }
  };

  const handleExportOrdersCsv = () => {
    if (orders.length === 0) {
      setFeedback({ tone: 'warning', text: 'No orders available to export.' });
      return;
    }
    const headers = [
      'Pass ID',
      'Status',
      'UPI Code',
      'UTR',
      'Sender UPI',
      'Amount INR',
      'Buyer Name',
      'Buyer Email',
      'Buyer Phone',
      'Workshops & Attendees',
      'Channel',
      'Match Source',
      'Overlap Ack',
      'Over Capacity',
      'Created At',
    ];

    const rows = [
      headers.map((h) => formatCsvCell(h)).join(','),
      ...orders.map((o) => {
        const attendeesText = o.attendees
          .map((a) => `${a.workshop_title}: ${a.attendee_name} (${a.attendee_phone})`)
          .join(' | ');
        return [
          formatCsvCell(o.pass_code),
          formatCsvCell(o.status),
          formatCsvCell(o.assigned_upi_code),
          formatCsvCell(o.utr_number),
          formatCsvCell(o.sender_upi_id),
          formatCsvCell((o.amount_paise / 100).toFixed(2)),
          formatCsvCell(o.buyer_name),
          formatCsvCell(o.buyer_email),
          formatCsvCell(o.buyer_phone),
          formatCsvCell(attendeesText),
          formatCsvCell(o.channel),
          formatCsvCell(o.match_source || ''),
          formatCsvCell(o.overlap_acknowledged ? 'YES' : 'NO'),
          formatCsvCell(o.over_capacity_flag ? 'YES' : 'NO'),
          formatCsvCell(o.created_at),
        ].join(',');
      }),
    ];

    const blob = new Blob(['\uFEFF' + rows.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `reach27_workshop_orders_${new Date().toISOString().slice(0, 10)}.csv`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setUpiFilter('');
    setStatusFilter('');
    setWorkshopFilter('');
    setChannelFilter('');
    setOrdersOffset(0);
  };

  const hasActiveFilters = Boolean(
    searchInput.trim() || upiFilter || statusFilter || workshopFilter || channelFilter,
  );

  const statusTone = (status: AdminWorkshopOrder['status']) =>
    status === 'APPROVED' ? 'adminSuccess' : status === 'REJECTED' ? 'adminDanger' : 'adminWarning';

  return (
    <div className="flex-1 min-w-0 overflow-x-clip pb-16 px-4 sm:px-6 lg:px-8 max-w-[1440px] w-full mx-auto font-admin flex flex-col gap-5 bg-[#0a0a0a] text-white cursor-auto">
      {/* Flush at top-0 (zero pt-28) */}
      <AdminNav
        sections={[]}
        backTo={isPrivileged ? '/superadmin/home' : '/admin/events'}
      />

      {/* Workspace Header & Primary Actions */}
      <header className="min-w-0 flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#262626] pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs uppercase tracking-widest text-neutral-400 break-words">
              {isPrivileged ? 'Superadmin Workspace' : 'Coordinator Workspace'} ·{' '}
              {user?.name || user?.email || 'Admin'}
            </p>
            <span
              className={`inline-flex items-center px-2 py-0.5 border text-[10px] font-bold uppercase tracking-wider ${
                isPrivileged
                  ? 'border-cyan-400/70 bg-cyan-950/50 text-cyan-200'
                  : 'border-[#525252] bg-[#141414] text-neutral-300'
              }`}
            >
              {isPrivileged ? 'Full Access · All QRs' : 'Scoped · Own QR(s) Only'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold uppercase tracking-tight text-white mt-1 break-words">
            {isPrivileged
              ? "REACH'27 Workshop Admin & QR Pool"
              : "REACH'27 Workshop Verification"}
          </h1>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 min-w-0">
          <button
            type="button"
            onClick={handleManualRefresh}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 text-xs font-bold uppercase tracking-wider hover:border-white hover:text-white cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Refresh</span>
          </button>

          {isPrivileged && (
            <button
              type="button"
              onClick={() => setManageDrawerOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 text-xs font-bold uppercase tracking-wider hover:border-white hover:text-white cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Workshops</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setQrDrawerOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 text-xs font-bold uppercase tracking-wider hover:border-white hover:text-white cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>QR Pool</span>
          </button>

          <button
            type="button"
            onClick={() => setCsvDrawerOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 text-xs font-bold uppercase tracking-wider hover:border-white hover:text-white cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>CSV Reconcile</span>
          </button>

          <button
            type="button"
            onClick={handleExportOrdersCsv}
            title="Exports currently loaded page rows only"
            className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-4 rounded-none border border-white bg-white text-black text-xs font-bold uppercase tracking-wider hover:bg-neutral-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{orders.length > 0 ? `Export Page (${orders.length})` : 'Export Page'}</span>
          </button>
        </div>
      </header>

      {/* Top 4-Card KPI Strip (2x2 on mobile, 4x1 on desktop; hidden on mobile while inspecting an order) */}
      <section
        aria-label="Workshop verification summary"
        className={`grid-cols-2 lg:grid-cols-4 gap-3 ${mobileInspectorOpen ? 'hidden lg:grid' : 'grid'}`}
      >
        <div className="border border-[#262626] bg-black p-3.5 sm:p-4 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-neutral-400">
              <span className="w-1.5 h-1.5 bg-amber-300 shrink-0" aria-hidden="true" />
              <span className="truncate">Pending</span>
            </p>
            <p className="text-2xl sm:text-3xl font-bold text-white tabular-nums mt-1.5">
              {pendingTotal ?? '—'}
            </p>
          </div>
          <div className="hidden sm:inline-flex items-center justify-center w-10 h-10 shrink-0 border border-[#333333] bg-[#141414] text-amber-200">
            <Clock className="w-4 h-4" aria-hidden="true" />
          </div>
        </div>

        <div className="border border-[#262626] bg-black p-3.5 sm:p-4 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-neutral-400">
              <span className="w-1.5 h-1.5 bg-emerald-300 shrink-0" aria-hidden="true" />
              <span className="truncate">Approved</span>
            </p>
            <p className="text-2xl sm:text-3xl font-bold text-white tabular-nums mt-1.5">
              {approvedTotal ?? '—'}
            </p>
          </div>
          <div className="hidden sm:inline-flex items-center justify-center w-10 h-10 shrink-0 border border-[#333333] bg-[#141414] text-emerald-200">
            <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          </div>
        </div>

        <div className="border border-[#262626] bg-black p-3.5 sm:p-4 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-neutral-400">
              <span className="w-1.5 h-1.5 bg-white shrink-0" aria-hidden="true" />
              <span className="truncate">Active QRs</span>
            </p>
            <p className="text-2xl sm:text-3xl font-bold text-white tabular-nums mt-1.5">
              {poolLoading && upiPool.length === 0 ? '—' : `${activeQrCount}/${scopedPool.length}`}
            </p>
          </div>
          <div className="hidden sm:inline-flex items-center justify-center w-10 h-10 shrink-0 border border-[#333333] bg-[#141414] text-neutral-200">
            <QrCode className="w-4 h-4" aria-hidden="true" />
          </div>
        </div>

        <div className="border border-[#262626] bg-black p-3.5 sm:p-4 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-neutral-400">
              <span className="w-1.5 h-1.5 bg-neutral-300 shrink-0" aria-hidden="true" />
              <span className="truncate">24h Volume</span>
            </p>
            <p className="font-admin text-xl sm:text-2xl xl:text-3xl font-bold text-white tabular-nums mt-1.5 truncate">
              {poolLoading && upiPool.length === 0 ? '—' : formatPaiseToInr(volume24hPaise)}
            </p>
          </div>
          <div className="hidden sm:inline-flex items-center justify-center w-10 h-10 shrink-0 border border-[#333333] bg-[#141414] text-neutral-200">
            <IndianRupee className="w-4 h-4" aria-hidden="true" />
          </div>
        </div>
      </section>

      {feedback && !csvDrawerOpen && !qrDrawerOpen && !manageDrawerOpen && !approveTarget && !rejectTarget && (
        <AlertBanner
          variant="admin"
          tone={feedback.tone}
          action={
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center border border-[#404040] text-neutral-200 hover:border-white cursor-pointer"
              aria-label="Dismiss message"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          }
        >
          {feedback.text}
        </AlertBanner>
      )}

      {/* Master–Detail Split View */}
      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-12 gap-4 items-start min-w-0">
        {/* LEFT PANE: Filter Bar + Paginated Selectable Order List */}
        <section
          aria-label="Orders list"
          className={`lg:col-span-5 space-y-3 min-w-0 ${mobileInspectorOpen ? 'hidden lg:block' : 'block'}`}
        >
          {/* Search & Filters Card */}
          <div className="border border-[#262626] bg-black p-3 space-y-2.5 min-w-0">
            <div className="flex items-stretch gap-2 min-w-0">
              <label htmlFor="ws-admin-search" className="relative block flex-1 min-w-0">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400"
                  aria-hidden="true"
                />
                <input
                  id="ws-admin-search"
                  name="q"
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search UTR, UPI, name..."
                  aria-label="Search workshop orders"
                  className={`${ADMIN_INPUT_CLS} min-w-0 max-w-full pl-9`}
                />
              </label>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="shrink-0 min-h-[44px] px-3 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white hover:text-white"
                >
                  Reset
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
              <select
                id="ws-admin-upi-filter"
                name="upi_code"
                aria-label="Filter by UPI Code"
                value={upiFilter}
                onChange={(e) => {
                  setUpiFilter(e.target.value);
                  setOrdersOffset(0);
                }}
                className={`${ADMIN_SELECT_CLS} min-w-0 max-w-full`}
              >
                <option value="">All UPI QRs</option>
                {upiPool.map((acc) => (
                  <option key={acc.upi_code} value={acc.upi_code}>
                    QR #{acc.upi_code} — {acc.owner_name}
                  </option>
                ))}
              </select>

              <select
                id="ws-admin-status-filter"
                name="status"
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setOrdersOffset(0);
                }}
                className={`${ADMIN_SELECT_CLS} min-w-0 max-w-full`}
              >
                <option value="">All Statuses</option>
                <option value="PENDING">PENDING</option>
                <option value="APPROVED">APPROVED</option>
                <option value="REJECTED">REJECTED</option>
              </select>

              <select
                id="ws-admin-workshop-filter"
                name="workshop_id"
                aria-label="Filter by workshop"
                value={workshopFilter}
                onChange={(e) => {
                  setWorkshopFilter(e.target.value);
                  setOrdersOffset(0);
                }}
                className={`${ADMIN_SELECT_CLS} min-w-0 max-w-full sm:col-span-2`}
              >
                <option value="">All Workshops</option>
                {catalog.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.title}
                  </option>
                ))}
              </select>

              <select
                id="ws-admin-channel-filter"
                name="channel"
                aria-label="Filter by channel"
                value={channelFilter}
                onChange={(e) => {
                  setChannelFilter(e.target.value);
                  setOrdersOffset(0);
                }}
                className={`${ADMIN_SELECT_CLS} min-w-0 max-w-full ${isPrivileged ? '' : 'sm:col-span-2'}`}
              >
                <option value="">Channel: All</option>
                <option value="ONLINE">ONLINE</option>
                <option value="ONSITE">ONSITE</option>
              </select>

              {isPrivileged && (
                <select
                  id="ws-admin-scope-filter"
                  name="scope"
                  aria-label="Admin scope"
                  value={scopeFilter}
                  onChange={(e) => {
                    setScopeFilter(e.target.value as 'all' | 'mine');
                    setOrdersOffset(0);
                  }}
                  className={`${ADMIN_SELECT_CLS} min-w-0 max-w-full`}
                >
                  <option value="all">Scope: All QRs</option>
                  <option value="mine">Scope: My QRs</option>
                </select>
              )}
            </div>
          </div>

          {/* Selectable Order Rows Card */}
          <div className="border border-[#262626] bg-black overflow-hidden min-w-0">
            <div className="hidden xl:grid grid-cols-12 gap-2 px-3.5 py-2.5 border-b border-[#262626] bg-[#111111] text-xs uppercase tracking-wider text-neutral-400">
              <span className="col-span-5">Buyer &amp; UTR</span>
              <span className="col-span-2">QR</span>
              <span className="col-span-3">Status</span>
              <span className="col-span-2 text-right">Amount</span>
            </div>

            {ordersLoading ? (
              <div
                role="status"
                className="p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
              >
                Loading orders...
              </div>
            ) : orders.length === 0 ? (
              <div
                role="status"
                className="p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
              >
                No orders match current filters.
              </div>
            ) : (
              <ul aria-label="Workshop orders" className="divide-y divide-[#262626]">
                {orders.map((order) => {
                  const isSelected = order.id === selectedOrderId;
                  return (
                    <li key={order.id}>
                      <button
                        type="button"
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => handleSelectOrder(order.id)}
                        className={`w-full text-left px-3.5 py-3 min-h-[44px] cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-white ${
                          isSelected
                            ? 'bg-[#141414] border-l-2 border-white'
                            : 'bg-black border-l-2 border-transparent hover:bg-[#101010]'
                        }`}
                      >
                        {/* Wide desktop (xl+) compact grid row prevents 1024px badge/date collision */}
                        <div className="hidden xl:grid grid-cols-12 gap-2 items-center min-w-0">
                          <div className="col-span-5 min-w-0">
                            <p className="text-sm font-bold text-white truncate">
                              {order.buyer_name}
                            </p>
                            <p className="text-xs text-neutral-400 tabular-nums truncate mt-0.5">
                              {order.utr_number}
                            </p>
                            {(order.over_capacity_flag || order.overlap_acknowledged) && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {order.over_capacity_flag && (
                                  <span className="text-xs uppercase tracking-wider px-1.5 py-0.5 border border-red-500/50 text-red-200 bg-red-950/30">
                                    Over Cap
                                  </span>
                                )}
                                {order.overlap_acknowledged && (
                                  <span className="text-xs uppercase tracking-wider px-1.5 py-0.5 border border-[#666666] text-neutral-300">
                                    Overlap
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="col-span-2 text-xs font-bold text-neutral-200 tabular-nums">
                            #{order.assigned_upi_code}
                          </div>

                          <div className="col-span-3 min-w-0">
                            <Badge tone={statusTone(order.status)}>{order.status}</Badge>
                          </div>

                          <div className="col-span-2 text-right min-w-0">
                            <p className="font-admin text-xs font-bold text-white tabular-nums">
                              {formatPaiseToInr(order.amount_paise)}
                            </p>
                            <p className="text-xs text-neutral-400 mt-0.5 truncate">
                              {formatShortDateTime(order.created_at)}
                            </p>
                          </div>
                        </div>

                        {/* Mobile/Tablet/1024px compact stacked row */}
                        <div className="xl:hidden space-y-2 min-w-0">
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold text-white truncate">
                                {order.buyer_name}
                              </p>
                              <p className="text-xs text-neutral-400 tabular-nums break-all">
                                UTR {order.utr_number}
                              </p>
                            </div>
                            <span className="font-admin text-xs font-bold text-white tabular-nums shrink-0">
                              {formatPaiseToInr(order.amount_paise)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-neutral-200 border border-[#666666] px-1.5 py-0.5 tabular-nums">
                                QR #{order.assigned_upi_code}
                              </span>
                              <Badge tone={statusTone(order.status)}>{order.status}</Badge>
                              {order.over_capacity_flag && (
                                <Badge tone="adminDanger">Over Cap</Badge>
                              )}
                              {order.overlap_acknowledged && (
                                <Badge tone="adminWarning">Overlap</Badge>
                              )}
                            </div>
                            <span className="text-xs text-neutral-400">
                              {formatShortDateTime(order.created_at)}
                            </span>
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Pagination Footer */}
            <div className="border-t border-[#262626] bg-[#111111] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-neutral-400">
              <span className="uppercase tracking-wider tabular-nums text-center sm:text-left">
                Showing {orders.length === 0 ? 0 : ordersOffset + 1}–
                {ordersOffset + orders.length} of {ordersTotal}
              </span>
              <div className="flex items-center justify-center sm:justify-end gap-1.5">
                <button
                  type="button"
                  disabled={ordersOffset === 0}
                  onClick={() => setOrdersOffset((o) => Math.max(0, o - PAGE_LIMIT))}
                  className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 font-bold uppercase cursor-pointer hover:border-white disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Prev</span>
                </button>
                <span className="px-2 tabular-nums text-neutral-300 font-bold">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={ordersOffset + orders.length >= ordersTotal}
                  onClick={() => setOrdersOffset((o) => o + PAGE_LIMIT)}
                  className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-none border border-[#404040] bg-[#141414] text-neutral-200 font-bold uppercase cursor-pointer hover:border-white disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <span>Next</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT PANE: Live Order Inspector */}
        <section
          aria-label="Order inspector"
          className={`lg:col-span-7 lg:sticky lg:top-[4.5rem] lg:self-start min-w-0 ${
            mobileInspectorOpen ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Mobile Back to List Button — high-contrast cyan accent matching workspace */}
          <button
            type="button"
            onClick={() => setMobileInspectorOpen(false)}
            className="lg:hidden mb-3 w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-none border border-cyan-400/90 bg-[#072630] text-cyan-100 text-xs font-bold uppercase tracking-wider hover:bg-cyan-900/70 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Back to Orders</span>
          </button>

          {!selectedOrder ? (
            <div className="border border-[#262626] bg-black p-12 text-center space-y-2">
              <p className="text-sm font-bold uppercase tracking-wider text-neutral-300">
                Select an order to inspect
              </p>
              <p className="text-xs text-neutral-400">
                Choose a row from the left list to review payment metadata, attendees, and approve
                or reject.
              </p>
            </div>
          ) : (
            <article className="border border-[#262626] bg-black p-4 sm:p-6 space-y-5 min-w-0 overflow-hidden">
              {/* Inspector Header */}
              <div className="space-y-3 border-b border-[#262626] pb-4 min-w-0">
                <div className="flex items-start justify-between gap-3 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <Badge tone={statusTone(selectedOrder.status)}>{selectedOrder.status}</Badge>
                    <Badge tone="adminNeutral">QR #{selectedOrder.assigned_upi_code}</Badge>
                    <Badge tone="adminNeutral">{selectedOrder.channel}</Badge>
                    {selectedOrder.match_source && (
                      <Badge tone="adminNeutral">{selectedOrder.match_source}</Badge>
                    )}
                    {selectedOrder.over_capacity_flag && (
                      <Badge tone="adminDanger">Over Capacity</Badge>
                    )}
                  </div>

                  <div className="text-right shrink-0">
                    <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                      Amount
                    </p>
                    <p className="font-admin text-xl sm:text-2xl font-bold text-white tabular-nums leading-tight">
                      {formatPaiseToInr(selectedOrder.amount_paise)}
                    </p>
                  </div>
                </div>

                <div className="min-w-0">
                  <h2 className="text-lg sm:text-xl font-bold text-white break-words">
                    {selectedOrder.buyer_name}
                  </h2>
                  <p className="text-xs text-neutral-400 mt-0.5 tabular-nums break-words">
                    Pass ID: <span className="text-neutral-200 font-bold">{selectedOrder.pass_code}</span>{' '}
                    · Submitted {formatFullDateTime(selectedOrder.created_at)}
                  </p>
                </div>
              </div>

              {/* Warnings */}
              {(selectedOrder.over_capacity_flag || selectedOrder.overlap_acknowledged) && (
                <div className="space-y-2">
                  {selectedOrder.over_capacity_flag && (
                    <AlertBanner variant="admin" tone="danger" title="Over-Capacity Flag">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          Workshop capacity filled while this payment completed. Verify before
                          approving or coordinate an overflow seat / refund.
                        </span>
                      </div>
                    </AlertBanner>
                  )}
                  {selectedOrder.overlap_acknowledged && (
                    <AlertBanner variant="admin" tone="warning" title="Overlapping Timings Confirmed">
                      The buyer explicitly confirmed overlapping workshop timings during checkout.
                    </AlertBanner>
                  )}
                </div>
              )}

              {/* Primary Verification Actions */}
              <div className="flex flex-wrap items-center gap-2.5">
                {selectedOrder.status === 'PENDING' ? (
                  <>
                    <button
                      type="button"
                      disabled={actionBusyId === selectedOrder.id}
                      onClick={() => {
                        setApproveTarget(selectedOrder);
                        setApproveError(null);
                      }}
                      className="inline-flex items-center justify-center gap-2 flex-1 sm:flex-none min-h-[44px] px-5 rounded-none border border-emerald-500/70 bg-emerald-950/40 text-emerald-200 text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-emerald-700 hover:border-emerald-600 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Approve Order</span>
                    </button>
                    <button
                      type="button"
                      disabled={actionBusyId === selectedOrder.id}
                      onClick={() => {
                        setRejectTarget(selectedOrder);
                        setRejectReason('');
                        setRejectError(null);
                      }}
                      className="inline-flex items-center justify-center gap-2 flex-1 sm:flex-none min-h-[44px] px-5 rounded-none border border-red-500/70 bg-red-950/40 text-red-200 text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-red-600 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <X className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Reject Order</span>
                    </button>
                  </>
                ) : (
                  <p className="text-xs uppercase tracking-wider text-neutral-400">
                    Order reviewed
                    {selectedOrder.reviewed_at
                      ? ` on ${formatFullDateTime(selectedOrder.reviewed_at)}`
                      : ''}
                  </p>
                )}
              </div>

              {/* Payment Metadata Grid */}
              <div className="border border-[#262626] bg-[#0d0d0d] overflow-hidden">
                <h3 className="px-4 py-2.5 border-b border-[#262626] bg-[#141414] text-xs font-bold uppercase tracking-widest text-neutral-300">
                  Payment Proof &amp; Metadata
                </h3>
                <dl className="grid grid-cols-1 sm:grid-cols-2 divide-y divide-[#262626] sm:divide-y-0">
                  <div className="px-4 py-3 min-w-0 sm:border-r sm:border-b border-[#262626]">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                      12-Digit UTR
                    </dt>
                    <dd className="mt-1 flex items-center justify-between gap-2 min-w-0">
                      <span className="font-admin text-base sm:text-[17px] font-bold text-white tabular-nums tracking-wider break-all">
                        {selectedOrder.utr_number}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyUtr(selectedOrder.utr_number)}
                        aria-label="Copy UTR"
                        className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] border border-[#525252] bg-[#141414] text-neutral-200 hover:border-white hover:text-white cursor-pointer"
                      >
                        {copiedUtr ? (
                          <Check className="w-4 h-4 text-emerald-300" aria-hidden="true" />
                        ) : (
                          <Copy className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>
                    </dd>
                  </div>

                  <div className="px-4 py-3 min-w-0 sm:border-b border-[#262626]">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                      Sender UPI ID
                    </dt>
                    <dd className="mt-1.5 text-sm sm:text-[15px] font-medium text-white break-all">
                      {selectedOrder.sender_upi_id}
                    </dd>
                  </div>

                  <div className="px-4 py-3 min-w-0 sm:border-r border-[#262626]">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                      Assigned QR Owner
                    </dt>
                    <dd className="mt-1.5 text-sm sm:text-[15px] font-medium text-white break-words">
                      QR #{selectedOrder.assigned_upi_code} · {selectedOrder.upi_owner_name}{' '}
                      <span className="text-neutral-300 text-xs font-normal">
                        ({selectedOrder.upi_status})
                      </span>
                    </dd>
                  </div>

                  <div className="px-4 py-3 min-w-0">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                      Buyer Contact
                    </dt>
                    <dd className="mt-1.5 space-y-0.5 text-sm sm:text-[15px] font-medium text-white break-words">
                      <div>
                        <a
                          href={`tel:${selectedOrder.buyer_phone}`}
                          className="underline underline-offset-2 hover:text-neutral-200 tabular-nums"
                        >
                          {selectedOrder.buyer_phone}
                        </a>
                      </div>
                      <div className="text-sm font-normal text-neutral-300 break-all">
                        {selectedOrder.buyer_email}
                      </div>
                    </dd>
                  </div>
                </dl>
              </div>

              {selectedOrder.rejection_reason && (
                <div className="border border-red-500/40 bg-red-950/20 p-4 space-y-1">
                  <p className="text-xs font-bold uppercase tracking-widest text-red-200">
                    Rejection Reason
                  </p>
                  <p className="text-sm text-red-100 leading-relaxed break-words">
                    {selectedOrder.rejection_reason}
                  </p>
                </div>
              )}

              {/* Attendee Roster */}
              <div className="border border-[#262626] bg-[#0d0d0d] overflow-hidden">
                <h3 className="px-4 py-2.5 border-b border-[#262626] bg-[#141414] text-xs font-bold uppercase tracking-widest text-neutral-300 tabular-nums">
                  Attendee Roster ({selectedOrder.attendees.length})
                </h3>
                <ul className="divide-y divide-[#262626]">
                  {selectedOrder.attendees.map((att) => (
                    <li
                      key={att.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-4"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm sm:text-[15px] font-bold text-white break-words">
                          {att.workshop_title}
                        </p>
                        <p className="text-sm text-neutral-200 break-words">
                          {att.attendee_name}{' '}
                          <span className="text-neutral-300">· {att.college}</span>
                        </p>
                      </div>
                      <div className="sm:text-right min-w-0 max-w-full space-y-0.5 text-sm text-neutral-300">
                        <p className="tabular-nums font-medium text-neutral-100">
                          {att.attendee_phone}
                        </p>
                        <p className="break-all min-w-0">{att.attendee_email}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          )}
        </section>
      </div>

      {/* Approve Order Confirmation Modal */}
      <Modal
        variant="admin"
        open={Boolean(approveTarget)}
        onOpenChange={(next) => {
          if (!next) {
            setApproveTarget(null);
            setApproveError(null);
          }
        }}
        title="Approve Workshop Payment"
        closeDisabled={Boolean(approveTarget && actionBusyId === approveTarget.id)}
        description={
          approveTarget
            ? `Pass ${approveTarget.pass_code} · ${approveTarget.buyer_name}`
            : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={actionBusyId === approveTarget?.id}
              onClick={() => {
                setApproveTarget(null);
                setApproveError(null);
              }}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={actionBusyId === approveTarget?.id}
              onClick={() => void handleConfirmApprove()}
              className="min-h-[44px] px-4 rounded-none border border-emerald-500 bg-emerald-700 text-white text-xs font-bold uppercase cursor-pointer hover:bg-emerald-600 disabled:opacity-50"
            >
              {actionBusyId === approveTarget?.id ? 'Approving...' : 'Confirm Approve'}
            </button>
          </div>
        }
      >
        {approveTarget && (
          <div className="space-y-3.5 text-xs">
            {approveError && (
              <AlertBanner variant="admin" tone="danger" title="Approval failed">
                {approveError}
              </AlertBanner>
            )}
            {approveTarget.over_capacity_flag && (
              <AlertBanner variant="admin" tone="warning" title="Over-Capacity Order">
                Workshop capacity filled while this payment completed. Approve only if you can
                accommodate the extra seat(s).
              </AlertBanner>
            )}
            <p className="text-neutral-300 leading-relaxed">
              Confirm you verified this exact credit inside your bank/UPI statement before
              approving.
            </p>
            <dl className="border border-[#262626] bg-[#0a0a0a] divide-y divide-[#262626]">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <dt className="uppercase text-neutral-400">Amount</dt>
                <dd className="font-bold text-white text-sm tabular-nums">
                  {formatPaiseToInr(approveTarget.amount_paise)}
                </dd>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <dt className="uppercase text-neutral-400">12-Digit UTR</dt>
                <dd className="font-mono font-bold text-white tabular-nums break-all">
                  {approveTarget.utr_number}
                </dd>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <dt className="uppercase text-neutral-400">Sender UPI</dt>
                <dd className="text-neutral-200 break-all">{approveTarget.sender_upi_id}</dd>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <dt className="uppercase text-neutral-400">Assigned QR</dt>
                <dd className="text-neutral-200">
                  QR #{approveTarget.assigned_upi_code} · {approveTarget.attendees.length}{' '}
                  {approveTarget.attendees.length === 1 ? 'seat' : 'seats'}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </Modal>

      {/* Reject Order Modal */}
      <Modal
        variant="admin"
        open={Boolean(rejectTarget)}
        onOpenChange={(next) => {
          if (!next) {
            setRejectTarget(null);
            setRejectError(null);
          }
        }}
        title="Reject Workshop Order"
        closeDisabled={Boolean(rejectTarget && actionBusyId === rejectTarget.id)}
        description={
          rejectTarget ? `Pass ${rejectTarget.pass_code} · UTR ${rejectTarget.utr_number}` : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={actionBusyId === rejectTarget?.id}
              onClick={() => {
                setRejectTarget(null);
                setRejectError(null);
              }}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="reject-order-form"
              disabled={actionBusyId === rejectTarget?.id}
              className="min-h-[44px] px-4 rounded-none border border-red-600 bg-red-700 text-white text-xs font-bold uppercase cursor-pointer hover:bg-red-600 disabled:opacity-50"
            >
              Confirm Reject
            </button>
          </div>
        }
      >
        <form id="reject-order-form" noValidate onSubmit={handleConfirmReject} className="space-y-3.5">
          <div className="space-y-2">
            <p className="text-xs uppercase text-neutral-300 font-bold">Quick Reasons</p>
            <div className="flex flex-wrap gap-2">
              {[
                'UTR not found in statement',
                'Wrong amount paid',
                'Duplicate UTR',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setRejectReason(preset);
                    setRejectError(null);
                  }}
                  className={`min-h-[44px] px-3 rounded-none border text-xs font-semibold cursor-pointer ${
                    rejectReason === preset
                      ? 'border-white bg-white text-black'
                      : 'border-[#666666] bg-[#141414] text-neutral-200 hover:border-white'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <label htmlFor="reject-reason" className="block text-xs uppercase text-neutral-300 font-bold">
            Rejection Reason (Required)
          </label>
          <textarea
            id="reject-reason"
            name="rejection_reason"
            required
            minLength={3}
            rows={3}
            aria-invalid={Boolean(rejectError) || undefined}
            aria-describedby={rejectError ? 'reject-reason-err' : undefined}
            value={rejectReason}
            onChange={(e) => {
              setRejectReason(e.target.value);
              if (rejectError && e.target.value.trim().length >= 3) {
                setRejectError(null);
              }
            }}
            placeholder="e.g., UTR not found in bank statement or amount mismatch"
            className={`${
              rejectError
                ? 'w-full min-h-[44px] rounded-none border-2 border-red-500 bg-[#1a0505] px-3 text-base text-white placeholder-neutral-400 cursor-text focus:border-red-400 focus:outline-none'
                : ADMIN_INPUT_CLS
            } py-2.5`}
          />
          {rejectError && (
            <p id="reject-reason-err" role="alert" className="flex items-start gap-1.5 text-xs text-red-200">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-300" aria-hidden="true" />
              <span>{rejectError}</span>
            </p>
          )}
        </form>
      </Modal>

      {/* Slide-Over Drawers */}
      <CsvReconcileDrawer
        open={csvDrawerOpen}
        onOpenChange={setCsvDrawerOpen}
        upiPool={upiPool}
        defaultUpiCode={upiFilter || selectedOrder?.assigned_upi_code || upiPool[0]?.upi_code || ''}
        feedback={feedback}
        onDismissFeedback={() => setFeedback(null)}
        onFeedback={setFeedback}
        onCommitted={refreshAfterOrderMutation}
      />

      <QrPoolDrawer
        open={qrDrawerOpen}
        onOpenChange={setQrDrawerOpen}
        upiPool={upiPool}
        loading={poolLoading}
        isPrivileged={isPrivileged}
        feedback={feedback}
        onDismissFeedback={() => setFeedback(null)}
        onRefresh={refreshAfterOrderMutation}
        onManualRefresh={handleManualRefresh}
        onFeedback={setFeedback}
      />

      {isPrivileged && (
        <WorkshopManageDrawer
          open={manageDrawerOpen}
          onOpenChange={setManageDrawerOpen}
          feedback={feedback}
          onDismissFeedback={() => setFeedback(null)}
          onFeedback={setFeedback}
          onCatalogChanged={() => void loadCatalog()}
        />
      )}
    </div>
  );
}
