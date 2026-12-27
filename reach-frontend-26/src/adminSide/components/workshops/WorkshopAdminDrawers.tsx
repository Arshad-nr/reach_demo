import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  FileSpreadsheet,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Badge } from '../../../components/ui/Badge';
import { AlertBanner } from '../../../components/ui/AlertBanner';
import { WorkshopSlideDrawer, type DrawerFeedback } from './WorkshopSlideDrawer';
import {
  isSafeQrImageUrl,
  validateAdminQrDraft,
  type AdminQrDraft,
  type AdminQrFieldErrors,
} from '../../../userSide/components/workshops/workshopValidation';
import {
  createAdminUpiAccountApi,
  emergencyRemoveUpiAccountApi,
  formatPaiseToInr,
  reconcileCsvApi,
  updateAdminUpiAccountApi,
  type AdminUpiAccount,
  type CsvReconcileResult,
} from '../../../services/workshopsApi';

export const ADMIN_INPUT_CLS =
  'w-full min-h-[44px] rounded-none border border-[#666666] bg-[#0a0a0a] px-3 text-base lg:text-sm text-white placeholder-neutral-400 cursor-text focus:border-white focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-white';

export const ADMIN_SELECT_CLS =
  'w-full min-h-[44px] rounded-none border border-[#666666] bg-[#0a0a0a] px-3 text-base lg:text-sm text-white cursor-pointer focus:border-white focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-white';

const ADMIN_ERR_INPUT_CLS =
  'w-full min-h-[44px] rounded-none border-2 border-red-500 bg-[#1a0505] px-3 text-base lg:text-sm text-white placeholder-neutral-400 cursor-text focus:border-red-400 focus:outline-none';

function AdminCurrency({ paise, className = '' }: { paise: number; className?: string }) {
  return <span className={`font-admin tabular-nums whitespace-nowrap ${className}`}>{formatPaiseToInr(paise)}</span>;
}

function AdminFieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-xs text-red-200 leading-snug mt-1">
      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-300" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

/* -------------------------------------------------------------------------- */
/* CSV Auto-Reconciliation Slide-Over Drawer                                  */
/* -------------------------------------------------------------------------- */

interface CsvReconcileDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  upiPool: AdminUpiAccount[];
  defaultUpiCode: string;
  feedback: DrawerFeedback | null;
  onDismissFeedback: () => void;
  onFeedback: (fb: DrawerFeedback) => void;
  onCommitted: () => void;
}

export const CsvReconcileDrawer: React.FC<CsvReconcileDrawerProps> = ({
  open,
  onOpenChange,
  upiPool,
  defaultUpiCode,
  feedback,
  onDismissFeedback,
  onFeedback,
  onCommitted,
}) => {
  const [upiCode, setUpiCode] = useState(defaultUpiCode);
  const [csvText, setCsvText] = useState('');
  const [result, setResult] = useState<CsvReconcileResult | null>(null);
  const [confirmBulkApprove, setConfirmBulkApprove] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wasOpenRef = React.useRef(false);
  const readerRef = React.useRef<FileReader | null>(null);
  const runInFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      readerRef.current?.abort();
      readerRef.current = null;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setUpiCode(defaultUpiCode || upiPool[0]?.upi_code || '');
      setResult(null);
      setConfirmBulkApprove(false);
      setValidationError(null);
    }
  }, [open, defaultUpiCode, upiPool]);

  React.useEffect(() => {
    return () => {
      readerRef.current?.abort();
    };
  }, []);

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setValidationError(null);
    const isCsv =
      file.name.toLowerCase().endsWith('.csv') || file.type === 'text/csv';
    if (!isCsv) {
      event.target.value = '';
      const msg = 'Only .csv files are supported. Please export your bank/UPI statement as CSV.';
      setValidationError(msg);
      onFeedback({ tone: 'danger', text: msg });
      return;
    }
    if (file.size === 0) {
      event.target.value = '';
      const msg = 'The selected CSV file is empty.';
      setValidationError(msg);
      onFeedback({ tone: 'danger', text: msg });
      return;
    }
    if (file.size > 750_000) {
      event.target.value = '';
      const msg = 'CSV file must be smaller than 750 KB.';
      setValidationError(msg);
      onFeedback({ tone: 'danger', text: msg });
      return;
    }
    const inputEl = event.target;
    readerRef.current?.abort();
    const reader = new FileReader();
    readerRef.current = reader;
    reader.onload = () => {
      if (readerRef.current !== reader) return;
      readerRef.current = null;
      inputEl.value = '';
      const content = String(reader.result || '').trim();
      if (!content) {
        setValidationError('The selected CSV file contains no readable text.');
        return;
      }
      setCsvText(content);
      setResult(null);
      setConfirmBulkApprove(false);
    };
    reader.onerror = () => {
      if (readerRef.current !== reader) return;
      readerRef.current = null;
      inputEl.value = '';
      onFeedback({ tone: 'danger', text: 'Could not read CSV file.' });
    };
    reader.onabort = () => {
      if (readerRef.current === reader) readerRef.current = null;
      inputEl.value = '';
    };
    reader.readAsText(file);
  };

  const handleRun = async (mode: 'preview' | 'commit') => {
    if (runInFlightRef.current) return;
    setValidationError(null);
    if (!upiCode) {
      setValidationError('Select a target UPI QR code before running reconciliation.');
      return;
    }
    if (!csvText.trim()) {
      setValidationError('Upload a .csv file or paste CSV rows to preview matches.');
      return;
    }
    if (csvText.length > 800_000) {
      setValidationError('CSV text must be smaller than 800,000 characters.');
      return;
    }
    if (mode === 'commit' && !confirmBulkApprove) {
      setValidationError('Tick the confirmation checkbox after reviewing the dry-run summary.');
      return;
    }
    runInFlightRef.current = true;
    setBusy(true);
    try {
      const res = await reconcileCsvApi({
        upi_code: upiCode,
        csv_text: csvText,
        mode,
      });
      setResult(res);
      setConfirmBulkApprove(false);
      if (mode === 'commit') {
        onFeedback({
          tone: 'success',
          text: `CSV auto-reconcile approved ${res.approved_count} order(s) for QR #${res.upi_code}.`,
        });
        onCommitted();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'CSV reconciliation failed.';
      setValidationError(msg);
      onFeedback({ tone: 'danger', text: msg });
    } finally {
      runInFlightRef.current = false;
      setBusy(false);
    }
  };

  return (
    <WorkshopSlideDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="CSV Auto-Reconciliation"
      description="Dry-run matches exact 12-digit UTR and exact rupee amount before bulk approval."
      size="lg"
      closeDisabled={busy}
      feedback={feedback}
      onDismissFeedback={onDismissFeedback}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={busy || !upiCode || !csvText.trim()}
            onClick={() => void handleRun('preview')}
            className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-white text-xs font-bold uppercase tracking-wider cursor-pointer hover:border-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy ? 'Working...' : 'Preview Matches'}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !result ||
              result.mode === 'commit' ||
              result.matched.length === 0 ||
              !confirmBulkApprove
            }
            onClick={() => void handleRun('commit')}
            className="min-h-[44px] px-5 rounded-none border border-white bg-white text-black text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-neutral-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {result?.mode === 'commit'
              ? `Approved ${result.approved_count} Order(s)`
              : `Approve ${result?.matched.length ?? 0} Exact Match(es)`}
          </button>
        </div>
      }
    >
      <div className="space-y-5 text-xs">
        <div className="border border-[#262626] bg-black p-4 flex items-start gap-3">
          <FileSpreadsheet className="w-4 h-4 text-neutral-300 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-neutral-300 leading-relaxed">
            Upload or paste a bank/UPI statement CSV for a single QR code. Only credit rows whose{' '}
            <strong className="text-white">12-digit UTR</strong> and{' '}
            <strong className="text-white">exact rupee amount</strong> match a pending order are
            approved. Debit/reversal rows are safely flagged and excluded.
          </p>
        </div>

        {validationError && (
          <AlertBanner variant="admin" tone="danger" title="Check CSV input">
            {validationError}
          </AlertBanner>
        )}

        <div className="border border-[#262626] bg-black p-4 space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <label htmlFor="csv-upi-code" className="space-y-1.5 block min-w-0">
              <span className="uppercase tracking-wider text-neutral-300 font-bold">
                Target UPI QR Code
              </span>
              <select
                id="csv-upi-code"
                name="csv_upi_code"
                value={upiCode}
                onChange={(e) => {
                  setUpiCode(e.target.value);
                  setResult(null);
                  setConfirmBulkApprove(false);
                  setValidationError(null);
                }}
                className={ADMIN_SELECT_CLS}
              >
                <option value="">Select QR...</option>
                {upiPool.map((acc) => (
                  <option key={acc.upi_code} value={acc.upi_code}>
                    QR #{acc.upi_code} — {acc.owner_name} ({acc.status})
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor="csv-file-input" className="space-y-1.5 block min-w-0">
              <span className="uppercase tracking-wider text-neutral-300 font-bold">
                Upload Bank/UPI CSV (.csv, max 750 KB)
              </span>
              <input
                id="csv-file-input"
                name="csv_file"
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileUpload}
                className="w-full min-h-[44px] rounded-none border border-[#666666] bg-[#0a0a0a] px-2 py-1.5 text-sm text-neutral-200 cursor-pointer file:mr-3 file:py-1.5 file:px-3 file:rounded-none file:border file:border-[#666666] file:bg-[#141414] file:text-white file:text-xs file:font-bold file:uppercase file:cursor-pointer"
              />
            </label>
          </div>

          <label htmlFor="csv-text-input" className="space-y-1.5 block">
            <span className="uppercase tracking-wider text-neutral-300 font-bold">
              Or Paste CSV Text
            </span>
            <textarea
              id="csv-text-input"
              name="csv_text"
              rows={6}
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                setResult(null);
                setConfirmBulkApprove(false);
                setValidationError(null);
              }}
              placeholder="UTR,Credit Amount&#10;412345678901,500.00"
              className={`${ADMIN_INPUT_CLS} font-admin py-2.5`}
            />
          </label>
        </div>

        {result && (
          <div className="border border-[#404040] bg-black p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262626] pb-3">
              <p className="text-white font-bold uppercase tracking-wider">
                {result.mode === 'commit' ? 'Reconciliation Complete' : 'Dry-Run Outcome Summary'}
              </p>
              <span className="text-neutral-300 tabular-nums">
                {result.parsed_rows} parsed · {result.skipped_rows} skipped/reversed
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="border border-emerald-500/40 bg-emerald-950/20 p-3">
                <div className="text-xl font-bold text-emerald-200 tabular-nums">
                  {result.matched.length}
                </div>
                <div className="text-xs uppercase tracking-wider text-neutral-300 mt-1">
                  Exact Matches
                </div>
              </div>
              <div className="border border-red-500/40 bg-red-950/20 p-3">
                <div className="text-xl font-bold text-red-200 tabular-nums">
                  {result.amount_mismatch.length}
                </div>
                <div className="text-xs uppercase tracking-wider text-neutral-300 mt-1">
                  Mismatch
                </div>
              </div>
              <div className="border border-[#666666] bg-[#141414] p-3">
                <div className="text-xl font-bold text-white tabular-nums">
                  {result.already_approved.length}
                </div>
                <div className="text-xs uppercase tracking-wider text-neutral-300 mt-1">
                  Already Approved
                </div>
              </div>
              <div className="border border-[#666666] bg-[#141414] p-3">
                <div className="text-xl font-bold text-neutral-200 tabular-nums">
                  {result.unmatched_csv_rows.length}
                </div>
                <div className="text-xs uppercase tracking-wider text-neutral-300 mt-1">
                  Unmatched Rows
                </div>
              </div>
            </div>

            {result.skipped_rows > 0 && (
              <AlertBanner variant="admin" tone="warning">
                {result.skipped_rows} row(s) were skipped during parsing (headers, blank lines, or
                negative/debit reversal entries excluded safely).
              </AlertBanner>
            )}

            {result.matched.length > 0 && (
              <div className="space-y-1.5">
                <p className="uppercase tracking-wider text-emerald-200 font-bold">
                  Matched Orders ({result.matched.length})
                </p>
                <div className="max-h-48 overflow-y-auto divide-y divide-[#262626] border border-[#262626]">
                  {result.matched.slice(0, 20).map((m) => (
                    <div
                      key={`${m.order_id}-${m.row_number}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-neutral-200"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-white">{m.pass_code}</span>{' '}
                        <span className="text-neutral-300">· {m.buyer_name}</span>
                        <div className="text-xs text-neutral-400 break-all">
                          Row {m.row_number} · UTR {m.utr_number}
                        </div>
                      </div>
                      <AdminCurrency paise={m.amount_paise} className="font-bold text-emerald-200 shrink-0" />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {result.amount_mismatch.length > 0 && (
              <div className="space-y-1.5">
                <p className="uppercase tracking-wider text-red-200 font-bold">
                  Amount Mismatches ({result.amount_mismatch.length})
                </p>
                <ul className="divide-y divide-[#262626] border border-red-500/40 bg-red-950/15">
                  {result.amount_mismatch.slice(0, 15).map((m) => (
                    <li
                      key={`${m.order_id}-${m.row_number}`}
                      className="px-3 py-2 text-red-200 break-words"
                    >
                      Row {m.row_number} · {m.pass_code} ({m.utr_number}): expected{' '}
                      <AdminCurrency paise={m.expected_paise} />, CSV{' '}
                      <AdminCurrency paise={m.csv_amount_paise} />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.mode === 'preview' && result.matched.length > 0 && (
              <label className="flex items-start gap-3 p-3.5 border border-[#666666] bg-[#141414] cursor-pointer text-xs text-neutral-100 min-h-[44px]">
                <input
                  id="csv-confirm-bulk"
                  name="confirm_bulk_approve"
                  type="checkbox"
                  checked={confirmBulkApprove}
                  onChange={(e) => {
                    setConfirmBulkApprove(e.target.checked);
                    setValidationError(null);
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-white cursor-pointer"
                />
                <span className="leading-relaxed">
                  I reviewed the dry-run summary above and confirm bulk-approving{' '}
                  <strong className="text-white">{result.matched.length}</strong> exact match(es)
                  for QR #{result.upi_code}.
                </span>
              </label>
            )}
          </div>
        )}
      </div>
    </WorkshopSlideDrawer>
  );
};

/* -------------------------------------------------------------------------- */
/* QR Pool Manager Slide-Over Drawer (with Add + Edit + Emergency Remove)     */
/* -------------------------------------------------------------------------- */

interface QrPoolDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  upiPool: AdminUpiAccount[];
  loading: boolean;
  isPrivileged: boolean;
  feedback: DrawerFeedback | null;
  onDismissFeedback: () => void;
  onRefresh: () => void;
  onManualRefresh?: () => void;
  onFeedback: (fb: DrawerFeedback) => void;
}

const EMPTY_QR_DRAFT: AdminQrDraft = {
  upi_code: '',
  owner_name: '',
  upi_id: '',
  qr_image_url: '',
  channel: 'ONLINE',
  daily_txn_cap: 15,
  daily_amount_cap_rupees: 40000,
};

export const QrPoolDrawer: React.FC<QrPoolDrawerProps> = ({
  open,
  onOpenChange,
  upiPool,
  loading,
  isPrivileged,
  feedback,
  onDismissFeedback,
  onRefresh,
  onManualRefresh,
  onFeedback,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [qrDraft, setQrDraft] = useState<AdminQrDraft>(EMPTY_QR_DRAFT);
  const [qrTouched, setQrTouched] = useState<Record<string, boolean>>({});
  const [qrSubmitted, setQrSubmitted] = useState(false);
  const [qrPreviewError, setQrPreviewError] = useState(false);
  const [qrFormError, setQrFormError] = useState<string | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  const [removeTarget, setRemoveTarget] = useState<AdminUpiAccount | null>(null);
  const [removeConfirmCode, setRemoveConfirmCode] = useState('');
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [statusTarget, setStatusTarget] = useState<{
    acc: AdminUpiAccount;
    nextStatus: AdminUpiAccount['status'];
  } | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [updatingQrCode, setUpdatingQrCode] = useState<string | null>(null);

  const saveInFlightRef = React.useRef(false);
  const removeInFlightRef = React.useRef(false);
  const statusInFlightRef = React.useRef<string | null>(null);

  const existingCodes = React.useMemo(() => upiPool.map((a) => a.upi_code), [upiPool]);

  const qrErrors: AdminQrFieldErrors = React.useMemo(
    () => validateAdminQrDraft(qrDraft, existingCodes, editingCode),
    [qrDraft, existingCodes, editingCode],
  );
  const qrHasErrors = Object.keys(qrErrors).length > 0;

  const statusOptions = isPrivileged
    ? (['ACTIVE', 'PAUSED', 'EXHAUSTED', 'ARCHIVED'] as const)
    : (['PAUSED', 'EXHAUSTED'] as const);

  const openAddModal = () => {
    setEditingCode(null);
    setQrDraft(EMPTY_QR_DRAFT);
    setQrTouched({});
    setQrSubmitted(false);
    setQrPreviewError(false);
    setQrFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (acc: AdminUpiAccount) => {
    setEditingCode(acc.upi_code);
    setQrDraft({
      upi_code: acc.upi_code,
      owner_name: acc.owner_name,
      upi_id: acc.upi_id,
      qr_image_url: acc.qr_image_url,
      channel: acc.channel,
      daily_txn_cap: acc.daily_txn_cap,
      daily_amount_cap_rupees: Math.round(acc.daily_amount_cap_paise / 100),
    });
    setQrTouched({});
    setQrSubmitted(false);
    setQrPreviewError(false);
    setQrFormError(null);
    setFormOpen(true);
  };

  const handleConfirmQrStatus = async () => {
    if (!statusTarget) return;
    const { acc, nextStatus } = statusTarget;
    if (statusInFlightRef.current === acc.upi_code) return;
    statusInFlightRef.current = acc.upi_code;
    setStatusError(null);
    setUpdatingQrCode(acc.upi_code);
    try {
      const res = await updateAdminUpiAccountApi(acc.upi_code, { status: nextStatus });
      onFeedback({
        tone: nextStatus === 'EMERGENCY_DISABLED' ? 'warning' : 'success',
        text: `QR #${acc.upi_code} marked ${nextStatus}.${
          res.affected_active_holds > 0
            ? ` ${res.affected_active_holds} active hold(s) prompted to switch QR.`
            : ''
        }`,
      });
      setStatusTarget(null);
      setStatusError(null);
      onRefresh();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to update QR status.');
    } finally {
      statusInFlightRef.current = null;
      setUpdatingQrCode(null);
    }
  };

  const handleSaveQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveInFlightRef.current) return;
    setQrSubmitted(true);
    setQrFormError(null);
    if (qrHasErrors) {
      setQrFormError('Please fix the highlighted fields below before saving.');
      return;
    }

    saveInFlightRef.current = true;
    setQrBusy(true);
    try {
      if (editingCode) {
        await updateAdminUpiAccountApi(editingCode, {
          owner_name: qrDraft.owner_name.trim(),
          upi_id: qrDraft.upi_id.trim(),
          qr_image_url: qrDraft.qr_image_url.trim(),
          channel: qrDraft.channel,
          daily_txn_cap: Number(qrDraft.daily_txn_cap),
          daily_amount_cap_paise: Math.round(Number(qrDraft.daily_amount_cap_rupees) * 100),
        });
        onFeedback({ tone: 'success', text: `Updated QR #${editingCode}.` });
      } else {
        await createAdminUpiAccountApi({
          upi_code: qrDraft.upi_code.trim(),
          owner_name: qrDraft.owner_name.trim(),
          upi_id: qrDraft.upi_id.trim(),
          qr_image_url: qrDraft.qr_image_url.trim(),
          channel: qrDraft.channel,
          daily_txn_cap: Number(qrDraft.daily_txn_cap),
          daily_amount_cap_paise: Math.round(Number(qrDraft.daily_amount_cap_rupees) * 100),
        });
        onFeedback({ tone: 'success', text: `Added QR #${qrDraft.upi_code.trim()} to the pool.` });
      }
      setFormOpen(false);
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save QR account.';
      setQrFormError(msg);
    } finally {
      saveInFlightRef.current = false;
      setQrBusy(false);
    }
  };

  const handleEmergencyRemove = async () => {
    if (!removeTarget || removeConfirmCode.trim() !== removeTarget.upi_code) return;
    if (removeInFlightRef.current) return;
    removeInFlightRef.current = true;
    setRemoveError(null);
    setRemoveBusy(true);
    try {
      const res = await emergencyRemoveUpiAccountApi(removeTarget.upi_code);
      onFeedback({
        tone: res.action === 'DELETED' ? 'success' : 'warning',
        text:
          res.action === 'DELETED'
            ? `QR #${res.upi_code} had 0 orders and was permanently deleted.`
            : `QR #${res.upi_code} has ${res.linked_orders} linked order(s) — marked EMERGENCY_DISABLED to preserve history. ${res.affected_active_holds} active hold(s) prompted to switch.`,
      });
      setRemoveTarget(null);
      setRemoveConfirmCode('');
      setRemoveError(null);
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Emergency remove failed.';
      setRemoveError(msg);
    } finally {
      removeInFlightRef.current = false;
      setRemoveBusy(false);
    }
  };

  const showQrErr = (field: keyof AdminQrDraft) =>
    qrSubmitted || qrTouched[field] ? qrErrors[field] : undefined;

  return (
    <>
      <WorkshopSlideDrawer
        open={open}
        onOpenChange={onOpenChange}
        title="UPI QR Pool Manager"
        description="Rolling 24h rotation caps, pauses, edits, and emergency disables."
        size="xl"
        closeDisabled={Boolean(updatingQrCode) || qrBusy || removeBusy}
        feedback={formOpen || removeTarget || statusTarget ? null : feedback}
        onDismissFeedback={onDismissFeedback}
        headerActions={
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={onManualRefresh ?? onRefresh}
              aria-label="Refresh QR pool"
              className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-none border border-[#666666] bg-[#141414] text-neutral-200 hover:border-white hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>
            {isPrivileged && (
              <button
                type="button"
                onClick={openAddModal}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-none border border-white bg-white text-black text-xs font-bold uppercase tracking-wider hover:bg-neutral-200 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Add QR</span>
              </button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          <div className="border border-[#404040] bg-black px-3.5 py-2.5 flex items-center gap-2.5 text-xs">
            <Info className="w-4 h-4 text-neutral-300 shrink-0" aria-hidden="true" />
            <p className="text-neutral-300 leading-snug">
              <strong className="text-white uppercase tracking-wider">History Safeguard:</strong>{' '}
              Past orders are preserved — only 0-order QRs can be deleted.
              {!isPrivileged && (
                <>
                  {' '}
                  <span className="text-amber-200 font-semibold">
                    Coordinator scope: Pause / Exhaust your own QR(s) only; add, edit, archive, and
                    remove require Superadmin.
                  </span>
                </>
              )}
            </p>
          </div>

          {loading ? (
            <div
              role="status"
              className="border border-[#262626] bg-black p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
            >
              Loading QR pool...
            </div>
          ) : upiPool.length === 0 ? (
            <div
              role="status"
              className="border border-[#262626] bg-black p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
            >
              No UPI QR accounts configured yet.
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] md:grid-cols-2 gap-4">
              {upiPool.map((acc) => {
                const txnPct = Math.min(
                  100,
                  Math.round((acc.txn_load_24h / Math.max(1, acc.daily_txn_cap)) * 100),
                );
                const amtPct = Math.min(
                  100,
                  Math.round(
                    (acc.amount_load_24h_paise / Math.max(1, acc.daily_amount_cap_paise)) * 100,
                  ),
                );
                const canPause =
                  acc.status !== 'EMERGENCY_DISABLED' && acc.status !== 'ARCHIVED';
                return (
                  <div
                    key={acc.upi_code}
                    className="border border-[#262626] bg-black p-4 space-y-4 min-w-0 overflow-hidden"
                  >
                    <div className="flex items-start justify-between gap-2.5 min-w-0">
                      <div className="min-w-0 flex-1 space-y-1">
                        <h3 className="text-sm font-bold text-white uppercase leading-snug break-words min-w-0">
                          QR #{acc.upi_code} · {acc.owner_name}
                        </h3>
                        <p className="text-xs text-neutral-300 font-mono break-all">{acc.upi_id}</p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-neutral-400 tabular-nums">
                          <Badge tone="adminNeutral">{acc.channel}</Badge>
                          <span>
                            {acc.linked_orders_count}{' '}
                            {acc.linked_orders_count === 1 ? 'order' : 'orders'}
                          </span>
                        </div>
                      </div>
                      <Badge
                        wrap
                        className="self-start shrink-0"
                        tone={
                          acc.status === 'ACTIVE'
                            ? 'adminSuccess'
                            : acc.status === 'EMERGENCY_DISABLED'
                              ? 'adminDanger'
                              : 'adminNeutral'
                        }
                      >
                        {acc.status}
                      </Badge>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex justify-between gap-2 text-neutral-300 min-w-0">
                          <span className="min-w-0">Rolling 24h Txns</span>
                          <span className="shrink-0 tabular-nums font-bold text-white">
                            {acc.txn_load_24h} / {acc.daily_txn_cap}
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`QR ${acc.upi_code} rolling 24h transaction cap`}
                          aria-valuemin={0}
                          aria-valuemax={acc.daily_txn_cap}
                          aria-valuenow={Math.min(acc.txn_load_24h, acc.daily_txn_cap)}
                          className="w-full h-2 bg-[#1f1f1f] border border-[#333333]"
                        >
                          <div className="h-full bg-white" style={{ width: `${txnPct}%` }} />
                        </div>
                        <p className="text-xs text-neutral-400 break-words tabular-nums">
                          {acc.approved_24h} approved · {acc.pending_24h} pending ·{' '}
                          {acc.active_holds} active {acc.active_holds === 1 ? 'hold' : 'holds'}
                        </p>
                      </div>

                      <div className="space-y-1">
                        <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-neutral-300 min-w-0">
                          <span className="min-w-0">Rolling 24h Amount</span>
                          <span className="shrink-0 tabular-nums font-bold text-white">
                            <AdminCurrency paise={acc.amount_load_24h_paise} /> /{' '}
                            <AdminCurrency paise={acc.daily_amount_cap_paise} />
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`QR ${acc.upi_code} rolling 24h amount cap`}
                          aria-valuemin={0}
                          aria-valuemax={acc.daily_amount_cap_paise}
                          aria-valuenow={Math.min(
                            acc.amount_load_24h_paise,
                            acc.daily_amount_cap_paise,
                          )}
                          className="w-full h-2 bg-[#1f1f1f] border border-[#333333]"
                        >
                          <div className="h-full bg-neutral-300" style={{ width: `${amtPct}%` }} />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2.5 pt-3 border-t border-[#262626]">
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                          Set Status
                        </p>
                        <div
                          className={`grid gap-1.5 ${
                            isPrivileged ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2'
                          }`}
                        >
                          {statusOptions.map((nextStatus) => (
                            <button
                              key={nextStatus}
                              type="button"
                              disabled={
                                updatingQrCode === acc.upi_code ||
                                acc.status === nextStatus ||
                                (!isPrivileged && !canPause)
                              }
                              onClick={() => {
                                setStatusTarget({ acc, nextStatus });
                                setStatusError(null);
                              }}
                              className={`min-h-[44px] px-2 text-xs font-bold uppercase border rounded-none cursor-pointer disabled:cursor-default ${
                                acc.status === nextStatus
                                  ? 'border-white bg-white text-black'
                                  : 'border-[#525252] bg-[#141414] text-neutral-200 hover:border-white hover:text-white disabled:opacity-40'
                              }`}
                            >
                              {nextStatus}
                            </button>
                          ))}
                        </div>
                      </div>

                      {isPrivileged && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            disabled={updatingQrCode === acc.upi_code}
                            onClick={() => openEditModal(acc)}
                            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            disabled={updatingQrCode === acc.upi_code}
                            onClick={() => {
                              setRemoveTarget(acc);
                              setRemoveConfirmCode('');
                              setRemoveError(null);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-none border border-red-500/70 bg-red-950/30 text-red-200 text-xs font-bold uppercase cursor-pointer hover:bg-red-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </WorkshopSlideDrawer>

      {/* Add / Edit QR Account Modal with Live Validation & Image Preview */}
      <Modal
        variant="admin"
        open={formOpen}
        onOpenChange={setFormOpen}
        title={editingCode ? `Edit QR #${editingCode}` : 'Add Replacement QR Account'}
        size="md"
        closeDisabled={qrBusy}
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={qrBusy}
              onClick={() => setFormOpen(false)}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="qr-account-form"
              disabled={qrBusy}
              className="min-h-[44px] px-5 rounded-none border border-white bg-white text-black text-xs font-bold uppercase cursor-pointer hover:bg-neutral-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {qrBusy ? 'Saving...' : editingCode ? 'Save Changes' : 'Add QR'}
            </button>
          </div>
        }
      >
        <form id="qr-account-form" noValidate onSubmit={handleSaveQr} className="space-y-3.5 text-xs">
          {qrFormError && (
            <AlertBanner variant="admin" tone="danger" title="Could not save QR">
              {qrFormError}
            </AlertBanner>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label htmlFor="qr-form-code" className="space-y-1 block">
              <span className="uppercase text-neutral-300 font-bold">Permanent UPI Code *</span>
              <input
                id="qr-form-code"
                name="upi_code"
                required
                disabled={Boolean(editingCode)}
                aria-invalid={Boolean(showQrErr('upi_code')) || undefined}
                aria-describedby={showQrErr('upi_code') ? 'qr-form-code-err' : undefined}
                value={qrDraft.upi_code}
                onBlur={() => setQrTouched((p) => ({ ...p, upi_code: true }))}
                onChange={(e) => {
                  setQrFormError(null);
                  setQrDraft((p) => ({ ...p, upi_code: e.target.value }));
                }}
                placeholder="e.g. 4"
                className={`${showQrErr('upi_code') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS} disabled:opacity-60`}
              />
              <AdminFieldError id="qr-form-code-err" message={showQrErr('upi_code')} />
            </label>
            <label htmlFor="qr-form-owner" className="space-y-1 block">
              <span className="uppercase text-neutral-300 font-bold">Owner Name *</span>
              <input
                id="qr-form-owner"
                name="owner_name"
                required
                aria-invalid={Boolean(showQrErr('owner_name')) || undefined}
                aria-describedby={showQrErr('owner_name') ? 'qr-form-owner-err' : undefined}
                value={qrDraft.owner_name}
                onBlur={() => setQrTouched((p) => ({ ...p, owner_name: true }))}
                onChange={(e) => {
                  setQrFormError(null);
                  setQrDraft((p) => ({ ...p, owner_name: e.target.value }));
                }}
                placeholder="Coordinator Name"
                className={showQrErr('owner_name') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS}
              />
              <AdminFieldError id="qr-form-owner-err" message={showQrErr('owner_name')} />
            </label>
          </div>

          <label htmlFor="qr-form-vpa" className="space-y-1 block">
            <span className="uppercase text-neutral-300 font-bold">UPI ID (VPA) *</span>
            <input
              id="qr-form-vpa"
              name="upi_id"
              required
              aria-invalid={Boolean(showQrErr('upi_id')) || undefined}
              aria-describedby={showQrErr('upi_id') ? 'qr-form-vpa-err' : undefined}
              value={qrDraft.upi_id}
              onBlur={() => setQrTouched((p) => ({ ...p, upi_id: true }))}
              onChange={(e) => {
                setQrFormError(null);
                setQrDraft((p) => ({ ...p, upi_id: e.target.value }));
              }}
              placeholder="name@okhdfcbank"
              className={showQrErr('upi_id') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS}
            />
            <AdminFieldError id="qr-form-vpa-err" message={showQrErr('upi_id')} />
          </label>

          <label htmlFor="qr-form-url" className="space-y-1 block">
            <span className="uppercase text-neutral-300 font-bold">Static QR Image URL *</span>
            <input
              id="qr-form-url"
              name="qr_image_url"
              required
              aria-invalid={Boolean(showQrErr('qr_image_url')) || undefined}
              aria-describedby={showQrErr('qr_image_url') ? 'qr-form-url-err' : undefined}
              value={qrDraft.qr_image_url}
              onBlur={() => setQrTouched((p) => ({ ...p, qr_image_url: true }))}
              onChange={(e) => {
                setQrPreviewError(false);
                setQrFormError(null);
                setQrDraft((p) => ({ ...p, qr_image_url: e.target.value }));
              }}
              placeholder="https://... or /qr/upi-4.png"
              className={showQrErr('qr_image_url') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS}
            />
            <AdminFieldError id="qr-form-url-err" message={showQrErr('qr_image_url')} />
          </label>

          {/* Live QR Image Preview */}
          {qrDraft.qr_image_url.trim() && isSafeQrImageUrl(qrDraft.qr_image_url) && (
            <div className="border border-[#404040] bg-black p-3 flex items-center gap-3">
              {!qrPreviewError ? (
                <img
                  src={qrDraft.qr_image_url.trim()}
                  alt="QR image preview"
                  width={64}
                  height={64}
                  decoding="async"
                  onError={() => setQrPreviewError(true)}
                  className="w-16 h-16 object-contain bg-white p-1 shrink-0"
                />
              ) : (
                <div className="w-16 h-16 border border-red-500/70 bg-red-950/30 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-red-300" aria-hidden="true" />
                </div>
              )}
              <div className="text-xs leading-snug min-w-0">
                {qrPreviewError ? (
                  <p role="alert" className="text-red-200 font-bold">
                    Image failed to load — verify the URL is reachable and public before saving.
                  </p>
                ) : (
                  <p className="text-neutral-300">
                    Preview loaded. Double-check the QR matches <strong className="text-white">{qrDraft.upi_id || 'this VPA'}</strong>.
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <label htmlFor="qr-form-channel" className="space-y-1 block">
              <span className="uppercase text-neutral-300 font-bold">Channel</span>
              <select
                id="qr-form-channel"
                name="channel"
                value={qrDraft.channel}
                onChange={(e) =>
                  setQrDraft((p) => ({
                    ...p,
                    channel: e.target.value as 'ONLINE' | 'ONSITE' | 'BOTH',
                  }))
                }
                className={ADMIN_SELECT_CLS}
              >
                <option value="ONLINE">ONLINE</option>
                <option value="ONSITE">ONSITE</option>
                <option value="BOTH">BOTH</option>
              </select>
            </label>
            <label htmlFor="qr-form-txn-cap" className="space-y-1 block">
              <span className="uppercase text-neutral-300 font-bold">Daily Txn Cap</span>
              <input
                id="qr-form-txn-cap"
                name="daily_txn_cap"
                type="number"
                min={1}
                max={500}
                required
                aria-invalid={Boolean(showQrErr('daily_txn_cap')) || undefined}
                aria-describedby={showQrErr('daily_txn_cap') ? 'qr-form-txn-cap-err' : undefined}
                value={qrDraft.daily_txn_cap}
                onBlur={() => setQrTouched((p) => ({ ...p, daily_txn_cap: true }))}
                onChange={(e) => {
                  setQrFormError(null);
                  setQrDraft((p) => ({ ...p, daily_txn_cap: e.target.value }));
                }}
                className={showQrErr('daily_txn_cap') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS}
              />
              <AdminFieldError id="qr-form-txn-cap-err" message={showQrErr('daily_txn_cap')} />
            </label>
            <label htmlFor="qr-form-amt-cap" className="space-y-1 block">
              <span className="uppercase text-neutral-300 font-bold">Daily Cap (INR)</span>
              <input
                id="qr-form-amt-cap"
                name="daily_amount_cap_rupees"
                type="number"
                min={100}
                max={5_000_000}
                required
                aria-invalid={Boolean(showQrErr('daily_amount_cap_rupees')) || undefined}
                aria-describedby={
                  showQrErr('daily_amount_cap_rupees') ? 'qr-form-amt-cap-err' : undefined
                }
                value={qrDraft.daily_amount_cap_rupees}
                onBlur={() => setQrTouched((p) => ({ ...p, daily_amount_cap_rupees: true }))}
                onChange={(e) => {
                  setQrFormError(null);
                  setQrDraft((p) => ({ ...p, daily_amount_cap_rupees: e.target.value }));
                }}
                className={
                  showQrErr('daily_amount_cap_rupees') ? ADMIN_ERR_INPUT_CLS : ADMIN_INPUT_CLS
                }
              />
              <AdminFieldError
                id="qr-form-amt-cap-err"
                message={showQrErr('daily_amount_cap_rupees')}
              />
            </label>
          </div>
        </form>
      </Modal>

      {/* Confirm QR Status Change Modal */}
      <Modal
        variant="admin"
        open={Boolean(statusTarget)}
        onOpenChange={(next) => {
          if (!next) {
            setStatusTarget(null);
            setStatusError(null);
          }
        }}
        title="Confirm QR Status Change"
        closeDisabled={Boolean(statusTarget && updatingQrCode === statusTarget.acc.upi_code)}
        description={
          statusTarget
            ? `QR #${statusTarget.acc.upi_code} — ${statusTarget.acc.owner_name}`
            : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(statusTarget && updatingQrCode === statusTarget.acc.upi_code)}
              onClick={() => {
                setStatusTarget(null);
                setStatusError(null);
              }}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={Boolean(statusTarget && updatingQrCode === statusTarget.acc.upi_code)}
              onClick={() => void handleConfirmQrStatus()}
              className="min-h-[44px] px-4 rounded-none border border-white bg-white text-black text-xs font-bold uppercase cursor-pointer hover:bg-neutral-200 disabled:opacity-50"
            >
              {statusTarget && updatingQrCode === statusTarget.acc.upi_code
                ? 'Updating...'
                : statusTarget
                  ? `Set ${statusTarget.nextStatus}`
                  : 'Confirm'}
            </button>
          </div>
        }
      >
        {statusTarget && (
          <div className="space-y-3 text-xs">
            {statusError && (
              <AlertBanner variant="admin" tone="danger" title="Status update failed">
                {statusError}
              </AlertBanner>
            )}
            <p className="text-neutral-300 leading-relaxed">
              Change QR <strong className="text-white">#{statusTarget.acc.upi_code}</strong> from{' '}
              <strong className="text-white">{statusTarget.acc.status}</strong> to{' '}
              <strong className="text-white">{statusTarget.nextStatus}</strong>?
            </p>
            {statusTarget.nextStatus !== 'ACTIVE' && statusTarget.acc.active_holds > 0 && (
              <AlertBanner variant="admin" tone="warning" title="Active Checkout Holds">
                {statusTarget.acc.active_holds} active hold(s) on this QR will be prompted to
                switch to a backup QR.
              </AlertBanner>
            )}
          </div>
        )}
      </Modal>

      {/* 2-Step Emergency Remove Modal */}
      <Modal
        variant="admin"
        open={Boolean(removeTarget)}
        onOpenChange={(next) => {
          if (!next) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
        title="Emergency Remove QR"
        closeDisabled={removeBusy}
        description={
          removeTarget ? `QR #${removeTarget.upi_code} — ${removeTarget.owner_name}` : undefined
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={removeBusy}
              onClick={() => setRemoveTarget(null)}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={removeBusy || removeConfirmCode.trim() !== removeTarget?.upi_code}
              onClick={() => void handleEmergencyRemove()}
              className="min-h-[44px] px-4 rounded-none border border-red-600 bg-red-700 text-white text-xs font-bold uppercase cursor-pointer hover:bg-red-600 disabled:opacity-50"
            >
              {removeTarget && removeTarget.linked_orders_count > 0
                ? 'Emergency Disable'
                : 'Delete QR'}
            </button>
          </div>
        }
      >
        {removeTarget && (
          <div className="space-y-4 text-xs">
            {removeError && (
              <AlertBanner variant="admin" tone="danger" title="Removal failed">
                {removeError}
              </AlertBanner>
            )}
            <AlertBanner variant="admin" tone="danger" title="Safeguard Active">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {removeTarget.linked_orders_count === 0
                    ? '0 linked orders — this QR will be permanently deleted (unpaid holds become unassigned).'
                    : `${removeTarget.linked_orders_count} linked order(s) — deletion is blocked. This QR will be marked EMERGENCY_DISABLED and all ${removeTarget.linked_orders_count} record(s) will be preserved.`}
                </span>
              </div>
            </AlertBanner>
            <label htmlFor="remove-confirm-code" className="space-y-1.5 block">
              <span className="uppercase text-neutral-300">
                Type <strong className="text-white">{removeTarget.upi_code}</strong> to confirm:
              </span>
              <input
                id="remove-confirm-code"
                name="confirm_upi_code"
                value={removeConfirmCode}
                onChange={(e) => {
                  setRemoveConfirmCode(e.target.value);
                  if (removeError) setRemoveError(null);
                }}
                placeholder={removeTarget.upi_code}
                className={`${ADMIN_INPUT_CLS} border-red-500/70`}
              />
            </label>
          </div>
        )}
      </Modal>
    </>
  );
};
