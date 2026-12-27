import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Braces,
  Cloud,
  Code2,
  Cog,
  Cpu,
  Database,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Badge } from '../../../components/ui/Badge';
import { AlertBanner } from '../../../components/ui/AlertBanner';
import { WorkshopSlideDrawer, type DrawerFeedback } from './WorkshopSlideDrawer';
import { ADMIN_INPUT_CLS, ADMIN_SELECT_CLS } from './WorkshopAdminDrawers';
import {
  createWorkshopApi,
  deleteWorkshopApi,
  fetchManagedWorkshops,
  formatPaiseToInr,
  formatTime12h,
  formatWorkshopShortDate,
  isAbortError,
  updateWorkshopApi,
  type ManagedWorkshop,
  type WorkshopCoordinatorInfo,
  type WorkshopSyllabusItem,
  type WorkshopWritePayload,
} from '../../../services/workshopsApi';

interface WorkshopManageDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feedback: DrawerFeedback | null;
  onDismissFeedback: () => void;
  onFeedback: (fb: DrawerFeedback) => void;
  onCatalogChanged: () => void;
}

type FormTab = 'basics' | 'details' | 'timeline';

interface EditableSyllabusRow {
  localId: string;
  title: string;
  duration: string;
  topicsText: string;
}

interface EditableCoordinatorRow {
  localId: string;
  name: string;
  phone: string;
  whatsapp: string;
  role: string;
}

interface WorkshopFormDraft {
  title: string;
  slug: string;
  subtitle: string;
  description: string;
  format: 'HANDS_ON' | 'DEMO';
  difficulty: string;
  banner_url: string;
  date: string;
  start_time: string;
  end_time: string;
  venue: string;
  fee_rupees: string;
  capacity: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  perksText: string;
  prerequisitesText: string;
  policiesText: string;
  speakerName: string;
  speakerRole: string;
  speakerOrg: string;
  speakerBio: string;
  speakerPhotoUrl: string;
  speakerLinkedinUrl: string;
  syllabus: EditableSyllabusRow[];
  coordinators: EditableCoordinatorRow[];
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const PHONE_RE = /^[+]?[\d\s()-]{8,20}$/;

function makeLocalId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function toInputTime(sqlTime: string): string {
  return String(sqlTime || '').slice(0, 5);
}

function linesToArray(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function hasValidPhoneDigits(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15;
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function isSafeImageInput(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (hasControlOrBackslash(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !/(^|\/)\.\.(\/|$)/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeHttpsUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function getPreviewWatermark(slug: string, title: string, format: 'HANDS_ON' | 'DEMO') {
  const hay = `${slug} ${title}`.toLowerCase();
  if (/(mobile|flutter|android|ios|fps)/.test(hay)) return { Icon: Smartphone, label: 'Smartphone' };
  if (/(react|design|a11y|frontend|css)/.test(hay)) return { Icon: Code2, label: 'Code2' };
  if (/(security|owasp|cyber|auth|xss)/.test(hay)) return { Icon: Shield, label: 'Shield' };
  if (/(postgres|database|sql|dbms|index)/.test(hay)) return { Icon: Database, label: 'Database' };
  if (/(kubernetes|k8s|cloud|docker|container)/.test(hay)) return { Icon: Cloud, label: 'Cloud' };
  if (/(vision|neural|\bml\b|edge)/.test(hay)) return { Icon: Network, label: 'Network' };
  if (/(genai|llm|rag|\bai\b)/.test(hay)) return { Icon: Cpu, label: 'Cpu' };
  if (/(ebpf|linux|kernel|trace|cli)/.test(hay)) return { Icon: Terminal, label: 'Terminal' };
  if (/(compiler|llvm|\bast\b|ir\b)/.test(hay)) return { Icon: Braces, label: 'Braces' };
  if (/(rust|high-throughput|system)/.test(hay)) return { Icon: Cog, label: 'Cog' };
  return format === 'DEMO'
    ? { Icon: Sparkles, label: 'Sparkles' }
    : { Icon: Wrench, label: 'Wrench' };
}

function createEmptyDraft(): WorkshopFormDraft {
  return {
    title: '',
    slug: '',
    subtitle: '',
    description: '',
    format: 'HANDS_ON',
    difficulty: 'Intermediate',
    banner_url: '',
    date: '2027-02-13',
    start_time: '10:00',
    end_time: '13:00',
    venue: '',
    fee_rupees: '499',
    capacity: '60',
    status: 'DRAFT',
    perksText: "Verified REACH'27 Participation Certificate",
    prerequisitesText: '',
    policiesText: 'Bring your college ID card and a charged laptop.',
    speakerName: '',
    speakerRole: '',
    speakerOrg: '',
    speakerBio: '',
    speakerPhotoUrl: '',
    speakerLinkedinUrl: '',
    syllabus: [],
    coordinators: [],
  };
}

function draftFromWorkshop(ws: ManagedWorkshop): WorkshopFormDraft {
  return {
    title: ws.title,
    slug: ws.slug,
    subtitle: ws.subtitle ?? '',
    description: ws.description,
    format: ws.format,
    difficulty: ws.difficulty,
    banner_url: ws.banner_url ?? '',
    date: String(ws.date).slice(0, 10),
    start_time: toInputTime(ws.start_time),
    end_time: toInputTime(ws.end_time),
    venue: ws.venue,
    fee_rupees: String(ws.fee_paise / 100),
    capacity: String(ws.capacity),
    status: ws.status,
    perksText: (ws.perks_json ?? []).join('\n'),
    prerequisitesText: (ws.prerequisites_json ?? []).join('\n'),
    policiesText: (ws.policies_json ?? []).join('\n'),
    speakerName: ws.speaker_json?.name ?? '',
    speakerRole: ws.speaker_json?.role ?? '',
    speakerOrg: ws.speaker_json?.organization ?? '',
    speakerBio: ws.speaker_json?.bio ?? '',
    speakerPhotoUrl: ws.speaker_json?.photo_url ?? '',
    speakerLinkedinUrl: ws.speaker_json?.linkedin_url ?? '',
    syllabus: (ws.syllabus_json ?? []).map((item) => ({
      localId: makeLocalId(),
      title: item.title,
      duration: item.duration ?? '',
      topicsText: (item.topics ?? []).join('\n'),
    })),
    coordinators: (ws.coordinators_json ?? []).map((c) => ({
      localId: makeLocalId(),
      name: c.name,
      phone: c.phone,
      whatsapp: c.whatsapp ?? '',
      role: c.role ?? '',
    })),
  };
}

type FieldErrors = Record<string, string>;

const FIELD_TAB_MAP: Record<string, FormTab> = {
  title: 'basics',
  slug: 'basics',
  subtitle: 'basics',
  difficulty: 'basics',
  date: 'basics',
  start_time: 'basics',
  end_time: 'basics',
  venue: 'basics',
  fee_rupees: 'basics',
  capacity: 'basics',
  banner_url: 'basics',
  description: 'details',
  speakerName: 'details',
  speakerRole: 'details',
  speakerOrg: 'details',
  speakerPhotoUrl: 'details',
  speakerLinkedinUrl: 'details',
};

function validateDraft(
  draft: WorkshopFormDraft,
  existingWorkshops: ManagedWorkshop[],
  editing: ManagedWorkshop | null,
): FieldErrors {
  const errs: FieldErrors = {};
  const title = draft.title.trim();
  const slug = draft.slug.trim().toLowerCase();

  if (title.length < 2) errs.title = 'Workshop title must be at least 2 characters.';
  else if (title.length > 200) errs.title = 'Title must be 200 characters or fewer.';

  if (slug.length < 2) errs.slug = 'URL slug is required (min 2 chars).';
  else if (slug.length > 120) errs.slug = 'Slug must be 120 characters or fewer.';
  else if (!SLUG_RE.test(slug)) {
    errs.slug = 'Use lowercase letters, numbers, and single hyphens only.';
  } else if (existingWorkshops.some((w) => w.slug === slug && w.id !== editing?.id)) {
    errs.slug = `Slug "${slug}" already exists.`;
  }

  if (draft.difficulty.trim().length < 2) errs.difficulty = 'Difficulty is required.';
  if (!isValidCalendarDate(draft.date.trim())) errs.date = 'Enter a valid date (YYYY-MM-DD).';
  if (!TIME_RE.test(draft.start_time.trim())) errs.start_time = 'Enter a valid start time (HH:MM).';
  if (!TIME_RE.test(draft.end_time.trim())) errs.end_time = 'Enter a valid end time (HH:MM).';
  else if (
    TIME_RE.test(draft.start_time.trim()) &&
    draft.end_time.trim() <= draft.start_time.trim()
  ) {
    errs.end_time = 'End time must be after start time.';
  }

  if (draft.venue.trim().length < 2) errs.venue = 'Venue is required.';

  const feeNum = Number(draft.fee_rupees);
  if (draft.fee_rupees.trim() === '' || !Number.isFinite(feeNum) || feeNum < 0) {
    errs.fee_rupees = 'Enter a valid fee (0 or greater).';
  } else if (feeNum > 100000) {
    errs.fee_rupees = 'Fee cannot exceed ₹1,00,000.';
  } else if (!/^\d+(?:\.\d{1,2})?$/.test(draft.fee_rupees.trim())) {
    errs.fee_rupees = 'Max 2 decimal places allowed.';
  }

  const capNum = Number(draft.capacity);
  if (
    draft.capacity.trim() === '' ||
    !Number.isInteger(capNum) ||
    capNum < 1 ||
    capNum > 5000
  ) {
    errs.capacity = 'Capacity must be a whole number (1–5000).';
  } else if (editing && capNum < editing.committed_seats) {
    errs.capacity = `Cannot go below ${editing.committed_seats} registered/pending seat(s).`;
  }

  if (draft.banner_url.trim() && !isSafeImageInput(draft.banner_url)) {
    errs.banner_url = 'Use https:, http:, or a relative /path.';
  }

  if (draft.description.trim().length < 10) {
    errs.description = 'Description must be at least 10 characters.';
  }

  const anySpeaker =
    draft.speakerName.trim() ||
    draft.speakerRole.trim() ||
    draft.speakerOrg.trim() ||
    draft.speakerBio.trim() ||
    draft.speakerPhotoUrl.trim() ||
    draft.speakerLinkedinUrl.trim();
  if (anySpeaker) {
    if (draft.speakerName.trim().length < 2) errs.speakerName = 'Speaker name is required.';
    if (draft.speakerRole.trim().length < 2) errs.speakerRole = 'Speaker role is required.';
    if (draft.speakerOrg.trim().length < 2) errs.speakerOrg = 'Organization is required.';
    if (draft.speakerPhotoUrl.trim() && !isSafeImageInput(draft.speakerPhotoUrl)) {
      errs.speakerPhotoUrl = 'Use https:, http:, or a relative /path.';
    }
    if (draft.speakerLinkedinUrl.trim() && !isSafeHttpsUrl(draft.speakerLinkedinUrl)) {
      errs.speakerLinkedinUrl = 'Use an https:// URL.';
    }
  }

  draft.syllabus.forEach((mod, idx) => {
    if (mod.title.trim().length < 2) errs[`syl_title_${idx}`] = 'Module title is required.';
    if (linesToArray(mod.topicsText).length === 0) {
      errs[`syl_topics_${idx}`] = 'Add at least one topic (one per line).';
    }
  });

  draft.coordinators.forEach((c, idx) => {
    if (c.name.trim().length < 2) errs[`coord_name_${idx}`] = 'Name is required.';
    if (!PHONE_RE.test(c.phone.trim()) || !hasValidPhoneDigits(c.phone)) {
      errs[`coord_phone_${idx}`] = 'Enter a valid 8–15 digit phone number.';
    }
    if (
      c.whatsapp.trim() &&
      (!PHONE_RE.test(c.whatsapp.trim()) || !hasValidPhoneDigits(c.whatsapp))
    ) {
      errs[`coord_wa_${idx}`] = 'Enter a valid WhatsApp number.';
    }
  });

  return errs;
}

const ERR_INPUT_CLS =
  'w-full min-h-[44px] rounded-none border-2 border-red-500 bg-[#1a0505] px-3 text-base text-white placeholder-neutral-400 cursor-text focus:border-red-400 focus:outline-none';

const TEXTAREA_CLS = `${ADMIN_INPUT_CLS} py-2.5 leading-relaxed`;

const FieldErr: React.FC<{ msg?: string }> = ({ msg }) =>
  msg ? (
    <p role="alert" className="flex items-start gap-1.5 text-xs text-red-200 mt-1">
      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-300" aria-hidden="true" />
      <span>{msg}</span>
    </p>
  ) : null;

export const WorkshopManageDrawer: React.FC<WorkshopManageDrawerProps> = ({
  open,
  onOpenChange,
  feedback,
  onDismissFeedback,
  onFeedback,
  onCatalogChanged,
}) => {
  const [items, setItems] = useState<ManagedWorkshop[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'DRAFT' | 'CLOSED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [updatingId, setUpdatingId] = useState<number | null>(null);

  // Add / Edit Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingWorkshop, setEditingWorkshop] = useState<ManagedWorkshop | null>(null);
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [activeTab, setActiveTab] = useState<FormTab>('basics');
  const [draft, setDraft] = useState<WorkshopFormDraft>(createEmptyDraft);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Delete & quick status confirmation modals
  const [statusTarget, setStatusTarget] = useState<{
    ws: ManagedWorkshop;
    nextStatus: 'OPEN' | 'CLOSED';
  } | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedWorkshop | null>(null);
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const saveInFlightRef = useRef(false);
  const deleteInFlightRef = useRef(false);

  const loadWorkshops = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchManagedWorkshops(controller.signal);
      if (controller.signal.aborted) return;
      setItems(data);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setLoadError(err instanceof Error ? err.message : 'Failed to load workshops.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  // Lazy-load ONLY when drawer opens (zero cost on normal page load!)
  useEffect(() => {
    if (!open) return undefined;
    void loadWorkshops();
    return () => {
      abortRef.current?.abort();
    };
  }, [open, loadWorkshops]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((ws) => {
      if (statusFilter !== 'ALL' && ws.status !== statusFilter) return false;
      if (q) {
        const hay = `${ws.title} ${ws.slug} ${ws.venue} ${ws.difficulty}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, statusFilter, searchQuery]);

  const errors = useMemo(
    () => validateDraft(draft, items, editingWorkshop),
    [draft, items, editingWorkshop],
  );
  const errorKeys = Object.keys(errors);

  const showErr = (key: string) => (submitted || touched[key] ? errors[key] : undefined);
  const markTouched = (key: string) => setTouched((prev) => ({ ...prev, [key]: true }));

  const tabHasError = (tab: FormTab) => {
    if (!submitted) return false;
    return errorKeys.some((k) => {
      if (k.startsWith('syl_') || k.startsWith('coord_')) return tab === 'timeline';
      return (FIELD_TAB_MAP[k] ?? 'basics') === tab;
    });
  };

  const openCreateModal = () => {
    setEditingWorkshop(null);
    setDraft(createEmptyDraft());
    setSlugManuallyEdited(false);
    setActiveTab('basics');
    setTouched({});
    setSubmitted(false);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (ws: ManagedWorkshop) => {
    setEditingWorkshop(ws);
    setDraft(draftFromWorkshop(ws));
    setSlugManuallyEdited(true);
    setActiveTab('basics');
    setTouched({});
    setSubmitted(false);
    setFormError(null);
    setFormOpen(true);
  };

  const handleConfirmQuickStatus = async () => {
    if (!statusTarget) return;
    const { ws, nextStatus } = statusTarget;
    if (updatingId === ws.id || ws.status === nextStatus) return;
    setUpdatingId(ws.id);
    setStatusError(null);
    try {
      await updateWorkshopApi(ws.id, { status: nextStatus });
      onFeedback({ tone: 'success', text: `"${ws.title}" marked ${nextStatus}.` });
      setStatusTarget(null);
      setStatusError(null);
      void loadWorkshops();
      onCatalogChanged();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to update workshop status.');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveInFlightRef.current) return;
    setSubmitted(true);
    setFormError(null);

    if (errorKeys.length > 0) {
      const firstKey = errorKeys[0];
      const targetTab =
        firstKey.startsWith('syl_') || firstKey.startsWith('coord_')
          ? 'timeline'
          : (FIELD_TAB_MAP[firstKey] ?? 'basics');
      setActiveTab(targetTab);
      setFormError(`Please fix ${errorKeys.length} highlighted field(s) before saving.`);
      return;
    }

    const syllabus: WorkshopSyllabusItem[] = draft.syllabus.map((mod) => ({
      title: mod.title.trim(),
      ...(mod.duration.trim() ? { duration: mod.duration.trim() } : {}),
      topics: linesToArray(mod.topicsText),
    }));

    const coordinators: WorkshopCoordinatorInfo[] = draft.coordinators.map((c) => ({
      name: c.name.trim(),
      phone: c.phone.trim(),
      ...(c.whatsapp.trim() ? { whatsapp: c.whatsapp.trim() } : {}),
      ...(c.role.trim() ? { role: c.role.trim() } : {}),
    }));

    const hasSpeaker = draft.speakerName.trim().length > 0;
    const payload: WorkshopWritePayload = {
      slug: draft.slug.trim().toLowerCase(),
      title: draft.title.trim(),
      subtitle: draft.subtitle.trim() || null,
      description: draft.description.trim(),
      format: draft.format,
      difficulty: draft.difficulty.trim(),
      banner_url: draft.banner_url.trim() || null,
      perks_json: linesToArray(draft.perksText),
      prerequisites_json: linesToArray(draft.prerequisitesText),
      policies_json: linesToArray(draft.policiesText),
      speaker_json: hasSpeaker
        ? {
            name: draft.speakerName.trim(),
            role: draft.speakerRole.trim(),
            organization: draft.speakerOrg.trim(),
            ...(draft.speakerBio.trim() ? { bio: draft.speakerBio.trim() } : {}),
            ...(draft.speakerPhotoUrl.trim() ? { photo_url: draft.speakerPhotoUrl.trim() } : {}),
            ...(draft.speakerLinkedinUrl.trim()
              ? { linkedin_url: draft.speakerLinkedinUrl.trim() }
              : {}),
          }
        : null,
      syllabus_json: syllabus,
      coordinators_json: coordinators,
      date: draft.date.trim(),
      start_time: draft.start_time.trim(),
      end_time: draft.end_time.trim(),
      venue: draft.venue.trim(),
      fee_paise: Math.round(Number(draft.fee_rupees) * 100),
      capacity: Number(draft.capacity),
      status: draft.status,
    };

    saveInFlightRef.current = true;
    setSaving(true);
    try {
      if (editingWorkshop) {
        await updateWorkshopApi(editingWorkshop.id, payload);
        onFeedback({ tone: 'success', text: `Updated "${payload.title}".` });
      } else {
        await createWorkshopApi(payload);
        onFeedback({
          tone: 'success',
          text: `Created "${payload.title}" (${payload.status}).`,
        });
      }
      setFormOpen(false);
      void loadWorkshops();
      onCatalogChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save workshop.');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteConfirmSlug.trim() !== deleteTarget.slug) return;
    if (deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteWorkshopApi(deleteTarget.id);
      onFeedback({ tone: 'success', text: `Deleted "${deleteTarget.title}".` });
      setDeleteTarget(null);
      setDeleteConfirmSlug('');
      void loadWorkshops();
      onCatalogChanged();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete workshop.');
    } finally {
      deleteInFlightRef.current = false;
      setDeleting(false);
    }
  };

  const statusTone = (status: ManagedWorkshop['status']) =>
    status === 'OPEN' ? 'adminSuccess' : status === 'CLOSED' ? 'adminDanger' : 'adminWarning';

  const watermarkPreview = getPreviewWatermark(draft.slug, draft.title, draft.format);
  const WatermarkIcon = watermarkPreview.Icon;

  return (
    <>
      <WorkshopSlideDrawer
        open={open}
        onOpenChange={onOpenChange}
        title="Manage Workshops"
        description="Create, edit, open/close, or delete 0-order workshops."
        size="xl"
        closeDisabled={saving || deleting || updatingId != null}
        feedback={formOpen || deleteTarget || statusTarget ? null : feedback}
        onDismissFeedback={onDismissFeedback}
        headerActions={
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => {
                onDismissFeedback();
                void loadWorkshops();
              }}
              aria-label="Refresh workshops list"
              className="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-none border border-[#666666] bg-[#141414] text-neutral-200 hover:border-white hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-none border border-white bg-white text-black text-xs font-bold uppercase tracking-wider hover:bg-neutral-200 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Add Workshop</span>
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Search + Status Filter Chips (100% client-side, 0 DB queries) */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <label htmlFor="ws-manage-search" className="relative flex-1 min-w-0">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400"
                aria-hidden="true"
              />
              <input
                id="ws-manage-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by title, slug, or venue..."
                className={`${ADMIN_INPUT_CLS} pl-9`}
              />
            </label>
            <div className="grid grid-cols-4 sm:flex gap-1.5" role="group" aria-label="Filter by status">
              {(['ALL', 'OPEN', 'DRAFT', 'CLOSED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  aria-pressed={statusFilter === st}
                  onClick={() => setStatusFilter(st)}
                  className={`min-h-[44px] px-2 sm:px-3 rounded-none border text-xs font-bold uppercase whitespace-nowrap cursor-pointer ${
                    statusFilter === st
                      ? 'border-white bg-white text-black'
                      : 'border-[#404040] bg-[#141414] text-neutral-300 hover:border-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {loadError && (
            <AlertBanner
              variant="admin"
              tone="danger"
              title="Could not load workshops"
              action={
                <button
                  type="button"
                  onClick={() => void loadWorkshops()}
                  className="min-h-[44px] px-3.5 rounded-none border border-red-400/70 bg-[#1a0505] text-red-100 text-xs font-bold uppercase cursor-pointer hover:border-white"
                >
                  Retry
                </button>
              }
            >
              {loadError}
            </AlertBanner>
          )}

          {loading ? (
            <div
              role="status"
              className="border border-[#262626] bg-black p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
            >
              Loading workshops...
            </div>
          ) : loadError ? null : filteredItems.length === 0 ? (
            <div
              role="status"
              className="border border-[#262626] bg-black p-10 text-center text-neutral-400 text-xs uppercase tracking-wider"
            >
              No workshops match current filters.
            </div>
          ) : (
            <ul className="space-y-3">
              {filteredItems.map((ws) => {
                const blockedDelete =
                  ws.linked_attendee_rows > 0 || ws.active_hold_seats > 0;
                const occPct = Math.min(
                  100,
                  Math.round((ws.occupied_seats / Math.max(1, ws.capacity)) * 100),
                );
                return (
                  <li
                    key={ws.id}
                    className="border border-[#262626] bg-black p-3.5 sm:p-4 space-y-3 min-w-0"
                  >
                    <div className="space-y-2 min-w-0">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <Badge tone={statusTone(ws.status)}>{ws.status}</Badge>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                            {ws.format === 'HANDS_ON' ? 'Hands-On' : 'Demo'} · {ws.difficulty}
                          </span>
                        </div>
                        <p className="shrink-0 text-base font-bold text-white tabular-nums">
                          {formatPaiseToInr(ws.fee_paise)}
                        </p>
                      </div>

                      <div className="min-w-0 space-y-0.5">
                        <h3 className="text-base font-bold text-white leading-snug break-words">
                          {ws.title}
                        </h3>
                        <p className="text-xs text-neutral-400 font-mono break-all">
                          /{ws.slug}
                        </p>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-neutral-300">
                          <span className="truncate">
                            {formatWorkshopShortDate(ws.date)} · {formatTime12h(ws.start_time)}–
                            {formatTime12h(ws.end_time)}
                          </span>
                          <span className="shrink-0 tabular-nums text-neutral-400">
                            {ws.occupied_seats}/{ws.capacity} seats
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-[#1a1a1a] border border-[#2c2c2c]">
                          <div className="h-full bg-neutral-300" style={{ width: `${occPct}%` }} />
                        </div>
                        <p className="text-xs text-neutral-400 break-words">{ws.venue}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 sm:flex sm:items-center sm:justify-end gap-1.5 pt-2.5 border-t border-[#1f1f1f]">
                        {ws.status !== 'OPEN' && (
                          <button
                            type="button"
                            disabled={updatingId === ws.id}
                            onClick={() => {
                              setStatusTarget({ ws, nextStatus: 'OPEN' });
                              setStatusError(null);
                            }}
                            className="inline-flex items-center justify-center min-h-[44px] px-2.5 sm:px-3.5 rounded-none border border-emerald-500/70 bg-emerald-950/40 text-emerald-200 text-xs font-bold uppercase cursor-pointer hover:bg-emerald-900/60 disabled:opacity-50"
                          >
                            Open
                          </button>
                        )}
                        {ws.status === 'OPEN' && (
                          <button
                            type="button"
                            disabled={updatingId === ws.id}
                            onClick={() => {
                              setStatusTarget({ ws, nextStatus: 'CLOSED' });
                              setStatusError(null);
                            }}
                            className="inline-flex items-center justify-center min-h-[44px] px-2.5 sm:px-3.5 rounded-none border border-amber-500/70 bg-amber-950/40 text-amber-200 text-xs font-bold uppercase cursor-pointer hover:bg-amber-900/60 disabled:opacity-50"
                          >
                            Close
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditModal(ws)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 sm:px-3.5 rounded-none border border-[#525252] bg-[#141414] text-neutral-100 text-xs font-bold uppercase cursor-pointer hover:border-white"
                        >
                          <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          disabled={blockedDelete}
                          title={
                            blockedDelete
                              ? `Cannot delete (${ws.linked_attendee_rows} order row(s), ${ws.active_hold_seats} active hold(s)) — close instead`
                              : 'Delete unused workshop'
                          }
                          onClick={() => {
                            setDeleteTarget(ws);
                            setDeleteConfirmSlug('');
                            setDeleteError(null);
                          }}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 sm:px-3.5 rounded-none border border-red-600/70 bg-[#1a0505] text-red-200 text-xs font-bold uppercase cursor-pointer hover:border-red-400 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </WorkshopSlideDrawer>

      {/* Add / Edit Workshop Modal */}
      <Modal
        variant="admin"
        open={formOpen}
        onOpenChange={(next) => {
          if (!next && !saving) setFormOpen(false);
        }}
        title={editingWorkshop ? `Edit Workshop` : 'Add New Workshop'}
        description={
          editingWorkshop
            ? `ID #${editingWorkshop.id} · ${editingWorkshop.committed_seats} committed seat(s)`
            : 'Fields marked * are required. Card parchment & watermark icon generate automatically.'
        }
        size="lg"
        closeDisabled={saving}
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 text-xs text-neutral-400">
              <WatermarkIcon className="w-4 h-4 text-neutral-200" aria-hidden="true" />
              <span>Auto watermark: {watermarkPreview.label}</span>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setFormOpen(false)}
                className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="ws-manage-form"
                disabled={saving}
                className="min-h-[44px] px-5 rounded-none border border-white bg-white text-black text-xs font-bold uppercase tracking-wider cursor-pointer hover:bg-neutral-200 disabled:opacity-50"
              >
                {saving
                  ? 'Saving...'
                  : editingWorkshop
                    ? 'Save Changes'
                    : 'Create Workshop'}
              </button>
            </div>
          </div>
        }
      >
        <form id="ws-manage-form" noValidate onSubmit={handleSave} className="space-y-4">
          {formError && (
            <AlertBanner variant="admin" tone="danger" title="Check form fields">
              {formError}
            </AlertBanner>
          )}

          {/* 3-Tab Switcher */}
          <div role="tablist" className="grid grid-cols-3 gap-1.5 border-b border-[#262626] pb-3">
            {(
              [
                { id: 'basics', label: 'Basics & Time', short: 'Basics' },
                { id: 'details', label: 'Details & Speaker', short: 'Details' },
                { id: 'timeline', label: 'Timeline & POCs', short: 'Timeline' },
              ] as Array<{ id: FormTab; label: string; short: string }>
            ).map((t) => {
              const active = activeTab === t.id;
              const hasErr = tabHasError(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(t.id)}
                  className={`min-h-[44px] px-2 rounded-none border text-xs font-bold uppercase tracking-wide whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-white bg-white text-black'
                      : hasErr
                        ? 'border-red-500 bg-[#1a0505] text-red-200'
                        : 'border-[#404040] bg-[#141414] text-neutral-300 hover:border-white'
                  }`}
                >
                  <span className="sm:hidden">{t.short}</span>
                  <span className="hidden sm:inline">{t.label}</span>
                  {hasErr ? ' !' : ''}
                </button>
              );
            })}
          </div>

          {/* TAB 1: BASICS & SCHEDULE */}
          <div className={activeTab === 'basics' ? 'space-y-3.5' : 'hidden'}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-bold uppercase text-neutral-300">Title *</span>
                <input
                  value={draft.title}
                  onBlur={() => markTouched('title')}
                  onChange={(e) => {
                    const title = e.target.value;
                    setDraft((p) => ({
                      ...p,
                      title,
                      ...(slugManuallyEdited ? {} : { slug: slugifyTitle(title) }),
                    }));
                  }}
                  placeholder="e.g., Practical CTF & Web Exploitation"
                  className={showErr('title') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('title')} />
              </label>

              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  URL Slug * (/workshops/...)
                </span>
                <input
                  value={draft.slug}
                  onBlur={() => markTouched('slug')}
                  onChange={(e) => {
                    setSlugManuallyEdited(true);
                    setDraft((p) => ({ ...p, slug: e.target.value.toLowerCase() }));
                  }}
                  placeholder="practical-ctf-reach27"
                  className={`${showErr('slug') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS} font-mono`}
                />
                <FieldErr msg={showErr('slug')} />
              </label>

              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-bold uppercase text-neutral-300">Subtitle</span>
                <input
                  value={draft.subtitle}
                  onChange={(e) => setDraft((p) => ({ ...p, subtitle: e.target.value }))}
                  placeholder="Concise one-line summary shown on detail page"
                  className={ADMIN_INPUT_CLS}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Format *</span>
                <select
                  value={draft.format}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, format: e.target.value as 'HANDS_ON' | 'DEMO' }))
                  }
                  className={ADMIN_SELECT_CLS}
                >
                  <option value="HANDS_ON">HANDS-ON</option>
                  <option value="DEMO">DEMO</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Status *</span>
                <select
                  value={draft.status}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      status: e.target.value as 'DRAFT' | 'OPEN' | 'CLOSED',
                    }))
                  }
                  className={ADMIN_SELECT_CLS}
                >
                  <option value="DRAFT">DRAFT (hidden from public)</option>
                  <option value="OPEN">OPEN (accepting registrations)</option>
                  <option value="CLOSED">CLOSED (sold out / hidden CTA)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Difficulty *</span>
                <input
                  value={draft.difficulty}
                  onBlur={() => markTouched('difficulty')}
                  onChange={(e) => setDraft((p) => ({ ...p, difficulty: e.target.value }))}
                  placeholder="Beginner-Friendly / Intermediate"
                  className={showErr('difficulty') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('difficulty')} />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Date *</span>
                <input
                  type="date"
                  value={draft.date}
                  onBlur={() => markTouched('date')}
                  onChange={(e) => setDraft((p) => ({ ...p, date: e.target.value }))}
                  className={`${showErr('date') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS} [color-scheme:dark]`}
                />
                <FieldErr msg={showErr('date')} />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Start Time *</span>
                <input
                  type="time"
                  value={draft.start_time}
                  onBlur={() => markTouched('start_time')}
                  onChange={(e) => setDraft((p) => ({ ...p, start_time: e.target.value }))}
                  className={`${showErr('start_time') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS} [color-scheme:dark]`}
                />
                <FieldErr msg={showErr('start_time')} />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">End Time *</span>
                <input
                  type="time"
                  value={draft.end_time}
                  onBlur={() => markTouched('end_time')}
                  onChange={(e) => setDraft((p) => ({ ...p, end_time: e.target.value }))}
                  className={`${showErr('end_time') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS} [color-scheme:dark]`}
                />
                <FieldErr msg={showErr('end_time')} />
              </label>

              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-bold uppercase text-neutral-300">Venue *</span>
                <input
                  value={draft.venue}
                  onBlur={() => markTouched('venue')}
                  onChange={(e) => setDraft((p) => ({ ...p, venue: e.target.value }))}
                  placeholder="DCSE Seminar Hall 1, CEG"
                  className={showErr('venue') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('venue')} />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">Fee (INR ₹) *</span>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  step="0.01"
                  value={draft.fee_rupees}
                  onBlur={() => markTouched('fee_rupees')}
                  onChange={(e) => setDraft((p) => ({ ...p, fee_rupees: e.target.value }))}
                  className={showErr('fee_rupees') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('fee_rupees')} />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  Capacity (Seats) *
                </span>
                <input
                  type="number"
                  min={editingWorkshop ? Math.max(1, editingWorkshop.committed_seats) : 1}
                  max={5000}
                  step={1}
                  value={draft.capacity}
                  onBlur={() => markTouched('capacity')}
                  onChange={(e) => setDraft((p) => ({ ...p, capacity: e.target.value }))}
                  className={showErr('capacity') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('capacity')} />
              </label>

              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  Banner URL (Optional)
                </span>
                <input
                  value={draft.banner_url}
                  onBlur={() => markTouched('banner_url')}
                  onChange={(e) => setDraft((p) => ({ ...p, banner_url: e.target.value }))}
                  placeholder="https://... or /banners/workshop.webp"
                  className={showErr('banner_url') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                />
                <FieldErr msg={showErr('banner_url')} />
              </label>
            </div>
          </div>

          {/* TAB 2: DETAILS & SPEAKER */}
          <div className={activeTab === 'details' ? 'space-y-3.5' : 'hidden'}>
            <label className="block space-y-1">
              <span className="text-xs font-bold uppercase text-neutral-300">
                Full Description * (min 10 chars)
              </span>
              <textarea
                rows={4}
                value={draft.description}
                onBlur={() => markTouched('description')}
                onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
                placeholder="Describe what participants will build, learn, and take away."
                className={showErr('description') ? `${ERR_INPUT_CLS} py-2.5` : TEXTAREA_CLS}
              />
              <FieldErr msg={showErr('description')} />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  Perks (1 per line)
                </span>
                <textarea
                  rows={3}
                  value={draft.perksText}
                  onChange={(e) => setDraft((p) => ({ ...p, perksText: e.target.value }))}
                  className={TEXTAREA_CLS}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  Prerequisites (1 per line)
                </span>
                <textarea
                  rows={3}
                  value={draft.prerequisitesText}
                  onChange={(e) => setDraft((p) => ({ ...p, prerequisitesText: e.target.value }))}
                  className={TEXTAREA_CLS}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase text-neutral-300">
                  Policies (1 per line)
                </span>
                <textarea
                  rows={3}
                  value={draft.policiesText}
                  onChange={(e) => setDraft((p) => ({ ...p, policiesText: e.target.value }))}
                  className={TEXTAREA_CLS}
                />
              </label>
            </div>

            <div className="pt-3 border-t border-[#262626] space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-neutral-300">
                Speaker (Optional — leave blank if TBA)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs uppercase text-neutral-400">Name</span>
                  <input
                    value={draft.speakerName}
                    onBlur={() => markTouched('speakerName')}
                    onChange={(e) => setDraft((p) => ({ ...p, speakerName: e.target.value }))}
                    className={showErr('speakerName') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                  />
                  <FieldErr msg={showErr('speakerName')} />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs uppercase text-neutral-400">Role</span>
                  <input
                    value={draft.speakerRole}
                    onBlur={() => markTouched('speakerRole')}
                    onChange={(e) => setDraft((p) => ({ ...p, speakerRole: e.target.value }))}
                    className={showErr('speakerRole') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                  />
                  <FieldErr msg={showErr('speakerRole')} />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs uppercase text-neutral-400">Organization</span>
                  <input
                    value={draft.speakerOrg}
                    onBlur={() => markTouched('speakerOrg')}
                    onChange={(e) => setDraft((p) => ({ ...p, speakerOrg: e.target.value }))}
                    className={showErr('speakerOrg') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                  />
                  <FieldErr msg={showErr('speakerOrg')} />
                </label>
                <label className="block space-y-1 sm:col-span-3">
                  <span className="text-xs uppercase text-neutral-400">Short Bio</span>
                  <textarea
                    rows={2}
                    value={draft.speakerBio}
                    onChange={(e) => setDraft((p) => ({ ...p, speakerBio: e.target.value }))}
                    className={TEXTAREA_CLS}
                  />
                </label>
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs uppercase text-neutral-400">Photo URL</span>
                  <input
                    value={draft.speakerPhotoUrl}
                    onBlur={() => markTouched('speakerPhotoUrl')}
                    onChange={(e) => setDraft((p) => ({ ...p, speakerPhotoUrl: e.target.value }))}
                    className={showErr('speakerPhotoUrl') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                  />
                  <FieldErr msg={showErr('speakerPhotoUrl')} />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs uppercase text-neutral-400">LinkedIn URL</span>
                  <input
                    value={draft.speakerLinkedinUrl}
                    onBlur={() => markTouched('speakerLinkedinUrl')}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, speakerLinkedinUrl: e.target.value }))
                    }
                    className={showErr('speakerLinkedinUrl') ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                  />
                  <FieldErr msg={showErr('speakerLinkedinUrl')} />
                </label>
              </div>
            </div>
          </div>

          {/* TAB 3: TIMELINE & COORDINATORS */}
          <div className={activeTab === 'timeline' ? 'space-y-5' : 'hidden'}>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-neutral-300">
                  Session Timeline ({draft.syllabus.length})
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      syllabus: [
                        ...p.syllabus,
                        { localId: makeLocalId(), title: '', duration: '60 min', topicsText: '' },
                      ],
                    }))
                  }
                  className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[#525252] bg-[#141414] text-neutral-100 text-xs font-bold uppercase cursor-pointer hover:border-white"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Add Module</span>
                </button>
              </div>
              {draft.syllabus.map((mod, idx) => (
                <div
                  key={mod.localId}
                  className="border border-[#262626] bg-[#0d0d0d] p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-neutral-400">
                      Module #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          syllabus: p.syllabus.filter((row) => row.localId !== mod.localId),
                        }))
                      }
                      className="min-h-[44px] px-2.5 rounded-none border border-red-600/60 text-red-200 text-xs font-bold uppercase cursor-pointer hover:border-red-400"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <label className="block space-y-1 sm:col-span-2">
                      <span className="text-xs uppercase text-neutral-400">Module Title *</span>
                      <input
                        value={mod.title}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            syllabus: p.syllabus.map((r) =>
                              r.localId === mod.localId ? { ...r, title: e.target.value } : r,
                            ),
                          }))
                        }
                        className={showErr(`syl_title_${idx}`) ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                      />
                      <FieldErr msg={showErr(`syl_title_${idx}`)} />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs uppercase text-neutral-400">Duration</span>
                      <input
                        value={mod.duration}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            syllabus: p.syllabus.map((r) =>
                              r.localId === mod.localId ? { ...r, duration: e.target.value } : r,
                            ),
                          }))
                        }
                        placeholder="60 min"
                        className={ADMIN_INPUT_CLS}
                      />
                    </label>
                    <label className="block space-y-1 sm:col-span-3">
                      <span className="text-xs uppercase text-neutral-400">
                        Topics * (1 per line)
                      </span>
                      <textarea
                        rows={2}
                        value={mod.topicsText}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            syllabus: p.syllabus.map((r) =>
                              r.localId === mod.localId ? { ...r, topicsText: e.target.value } : r,
                            ),
                          }))
                        }
                        className={
                          showErr(`syl_topics_${idx}`) ? `${ERR_INPUT_CLS} py-2.5` : TEXTAREA_CLS
                        }
                      />
                      <FieldErr msg={showErr(`syl_topics_${idx}`)} />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-4 border-t border-[#262626] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-neutral-300">
                  Student Coordinators ({draft.coordinators.length})
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      coordinators: [
                        ...p.coordinators,
                        { localId: makeLocalId(), name: '', phone: '', whatsapp: '', role: '' },
                      ],
                    }))
                  }
                  className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-none border border-[#525252] bg-[#141414] text-neutral-100 text-xs font-bold uppercase cursor-pointer hover:border-white"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Add POC</span>
                </button>
              </div>
              {draft.coordinators.map((c, idx) => (
                <div
                  key={c.localId}
                  className="border border-[#262626] bg-[#0d0d0d] p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-neutral-400">
                      Coordinator #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          coordinators: p.coordinators.filter((row) => row.localId !== c.localId),
                        }))
                      }
                      className="min-h-[44px] px-2.5 rounded-none border border-red-600/60 text-red-200 text-xs font-bold uppercase cursor-pointer hover:border-red-400"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-xs uppercase text-neutral-400">Name *</span>
                      <input
                        value={c.name}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            coordinators: p.coordinators.map((r) =>
                              r.localId === c.localId ? { ...r, name: e.target.value } : r,
                            ),
                          }))
                        }
                        className={showErr(`coord_name_${idx}`) ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                      />
                      <FieldErr msg={showErr(`coord_name_${idx}`)} />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs uppercase text-neutral-400">Role</span>
                      <input
                        value={c.role}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            coordinators: p.coordinators.map((r) =>
                              r.localId === c.localId ? { ...r, role: e.target.value } : r,
                            ),
                          }))
                        }
                        placeholder="Lead Coordinator"
                        className={ADMIN_INPUT_CLS}
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs uppercase text-neutral-400">Phone *</span>
                      <input
                        value={c.phone}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            coordinators: p.coordinators.map((r) =>
                              r.localId === c.localId ? { ...r, phone: e.target.value } : r,
                            ),
                          }))
                        }
                        placeholder="+919876543210"
                        className={showErr(`coord_phone_${idx}`) ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                      />
                      <FieldErr msg={showErr(`coord_phone_${idx}`)} />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs uppercase text-neutral-400">WhatsApp</span>
                      <input
                        value={c.whatsapp}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            coordinators: p.coordinators.map((r) =>
                              r.localId === c.localId ? { ...r, whatsapp: e.target.value } : r,
                            ),
                          }))
                        }
                        placeholder="919876543210"
                        className={showErr(`coord_wa_${idx}`) ? ERR_INPUT_CLS : ADMIN_INPUT_CLS}
                      />
                      <FieldErr msg={showErr(`coord_wa_${idx}`)} />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </form>
      </Modal>

      {/* Confirm Workshop Open / Close Modal */}
      <Modal
        variant="admin"
        open={Boolean(statusTarget)}
        onOpenChange={(next) => {
          if (!next && updatingId == null) {
            setStatusTarget(null);
            setStatusError(null);
          }
        }}
        title={statusTarget?.nextStatus === 'OPEN' ? 'Open Workshop' : 'Close Workshop'}
        description={statusTarget ? statusTarget.ws.title : undefined}
        size="sm"
        closeDisabled={updatingId != null}
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={updatingId != null}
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
              disabled={updatingId != null}
              onClick={() => void handleConfirmQuickStatus()}
              className={`min-h-[44px] px-4 rounded-none border text-xs font-bold uppercase cursor-pointer disabled:opacity-50 ${
                statusTarget?.nextStatus === 'OPEN'
                  ? 'border-emerald-500 bg-emerald-700 text-white hover:bg-emerald-600'
                  : 'border-amber-500 bg-amber-600 text-black hover:bg-amber-500'
              }`}
            >
              {updatingId != null
                ? 'Updating...'
                : statusTarget?.nextStatus === 'OPEN'
                  ? 'Confirm Open'
                  : 'Confirm Close'}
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
              {statusTarget.nextStatus === 'OPEN'
                ? 'This workshop will become visible on /workshops and start accepting student registrations immediately.'
                : 'This workshop will stop accepting new student registrations immediately. Existing orders and seat history remain preserved.'}
            </p>
          </div>
        )}
      </Modal>

      {/* 2-Step Delete Confirmation Modal */}
      <Modal
        variant="admin"
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next && !deleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        title="Delete Workshop"
        description={deleteTarget ? deleteTarget.title : undefined}
        size="sm"
        closeDisabled={deleting}
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px] px-4 rounded-none border border-[#666666] bg-[#141414] text-neutral-200 text-xs font-bold uppercase cursor-pointer hover:border-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting || deleteConfirmSlug.trim() !== deleteTarget?.slug}
              onClick={() => void handleConfirmDelete()}
              className="min-h-[44px] px-4 rounded-none border border-red-600 bg-red-700 text-white text-xs font-bold uppercase cursor-pointer hover:bg-red-600 disabled:opacity-50"
            >
              {deleting ? 'Deleting...' : 'Delete Permanently'}
            </button>
          </div>
        }
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            {deleteError && (
              <AlertBanner variant="admin" tone="danger" title="Delete blocked">
                {deleteError}
              </AlertBanner>
            )}
            <AlertBanner variant="admin" tone="danger" title="Permanent Action">
              This workshop has 0 orders and 0 active holds. Deleting cannot be undone.
            </AlertBanner>
            <label htmlFor="delete-confirm-slug" className="block space-y-1.5">
              <span className="uppercase text-neutral-300">
                Type{' '}
                <strong className="normal-case text-white font-mono">
                  {deleteTarget.slug}
                </strong>{' '}
                to confirm:
              </span>
              <input
                id="delete-confirm-slug"
                value={deleteConfirmSlug}
                onChange={(e) => setDeleteConfirmSlug(e.target.value)}
                placeholder={deleteTarget.slug}
                className={`${ADMIN_INPUT_CLS} border-red-500/70 font-mono`}
              />
            </label>
          </div>
        )}
      </Modal>
    </>
  );
};
