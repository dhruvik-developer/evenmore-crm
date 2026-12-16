import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Pencil, Download, MoreHorizontal, RefreshCw,
  FileText, Upload, Trash2, X, CheckCircle2, Plus, ChevronDown,
  Handshake, UserRound, FolderOpen, Link2, Phone, Flag, Users, FolderPlus,
  PenTool, Mail, Check, XCircle, FileCheck, Printer, Loader2,
} from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import './ContractDetailPage.css';
import { printContract, downloadContractAsPdf } from '../../../utils/contractPrint';
import { useAppStore } from '../../../stores/appStore';
import { hasPlanFeature } from '../../../utils/navAccess';
import { loadProjects } from '../../../services/dealProjectService';
import { describeError, pullDealActivities } from '../../../services/crmSync';
import { uploadFileToBackend } from '../../../services/fileUploadService';
import { resolveFileUrl } from '../../../services/api';
import { useCrmStore } from '../../../stores/crmStore';
import { useERP } from '../../../context/ERPContext';
import {
  captureContractSignature,
  updateContractWorkflowStatus,
  generateContractPdf,
  sendContractEmail,
} from '../../../services/upgradeService';

import {
  CONTRACT_TYPES,
  CONTRACT_TEMPLATES,
  findContract,
  createContract,
  updateContract,
  deleteContract,
  appendDealActivity,
  addDealActivity,
  formatContractMoney,
  formatContractDate,
  getContractDisplayStatus,
} from '../../../services/contractService';

/** `YYYY-MM-DD` of the day after `isoDate` (local calendar, no TZ shift). */
function nextIsoDay(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  if (!y || !m || !d) return undefined;
  const next = new Date(y, m - 1, d + 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
}

function statusTone(status) {
  if (/^(active|accepted)$/i.test(status)) return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
  if (/expiring/i.test(status)) return 'bg-amber-50 text-amber-700 border border-amber-200';
  if (/^(expired|declined|cancelled)$/i.test(status)) return 'bg-rose-50 text-rose-700 border border-rose-200';
  return 'bg-slate-100 text-slate-600 border border-slate-200';
}

function getContractDurationLabel(startDate, endDate) {
  if (!startDate || !endDate) return '—';
  const start = new Date(`${String(startDate).slice(0, 10)}T00:00:00`);
  const end = new Date(`${String(endDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return '—';
  const days = Math.round((end - start) / 86400000) + 1;
  return `${days} day${days === 1 ? '' : 's'}`;
}

function getRemainingDaysLabel(endDate, status) {
  if (/^(closed|cancelled|declined)$/i.test(status)) return status;
  if (!endDate) return 'No end date';
  const end = new Date(`${String(endDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(end.getTime())) return '—';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((end - today) / 86400000);
  if (diff < 0) return `Expired ${Math.abs(diff)}d ago`;
  if (diff === 0) return 'Expires today';
  return `${diff} day${diff === 1 ? '' : 's'} remaining`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function activityStyle(kind) {
  if (/creat/i.test(kind)) return { Icon: FolderPlus, background: '#d1fae5', color: '#059669' };
  if (/status/i.test(kind)) return { Icon: Flag, background: '#ffedd5', color: '#ea580c' };
  if (/deal|link|project/i.test(kind)) return { Icon: Link2, background: '#e0f2fe', color: '#0284c7' };
  if (/call/i.test(kind)) return { Icon: Phone, background: '#dcfce7', color: '#16a34a' };
  if (/note/i.test(kind)) return { Icon: FileText, background: '#fef3c7', color: '#d97706' };
  if (/quotation/i.test(kind)) return { Icon: FileText, background: '#dbeafe', color: '#2563eb' };
  if (/meeting/i.test(kind)) return { Icon: Users, background: '#ede9fe', color: '#7c3aed' };
  if (/task/i.test(kind)) return { Icon: CheckCircle2, background: '#e0f2fe', color: '#0284c7' };
  if (/update/i.test(kind)) return { Icon: Pencil, background: '#f1f5f9', color: '#475569' };
  return { Icon: CheckCircle2, background: '#eef2ff', color: '#4f46e5' };
}

function ContractActivitiesTimeline({ activities }) {
  if (!activities.length) return <p className="text-center py-8 text-xs text-slate-400">No activities recorded yet.</p>;
  const sorted = [...activities].sort((a, b) => (Date.parse(b.timestamp || b.time) || 0) - (Date.parse(a.timestamp || a.time) || 0));
  return (
    <ol className="contract-activity-list">
      {sorted.map((item, index) => {
        const stamp = new Date(item.timestamp || item.time);
        const valid = !Number.isNaN(stamp.getTime());
        const dateText = valid ? `${String(stamp.getDate()).padStart(2, '0')} ${MONTHS[stamp.getMonth()]} ${stamp.getFullYear()}` : '—';
        const timeText = valid ? stamp.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '';
        const kind = item.activityType || (item.type === 'contract-created' ? 'Contract Created' : item.type === 'deal-updated' ? 'Status Changed' : 'Note Added');
        const { Icon, background, color } = activityStyle(kind);
        const detail = [item.title, item.description].filter(Boolean).filter((value, position, list) => list.indexOf(value) === position).join(' — ');
        return (
          <li key={item.id || index}>
            <div className="contract-activity-stamp"><strong>{dateText}</strong><span>{timeText}</span></div>
            <span className="contract-activity-icon" style={{ background, color }}><Icon size={13} /></span>
            <div className="contract-activity-detail"><strong>{kind}</strong><p>{detail || kind}</p><p>{item.actor || 'CRM User'}{item.previousStatus && item.newStatus ? ` · ${item.previousStatus} → ${item.newStatus}` : ''}</p></div>
          </li>
        );
      })}
    </ol>
  );
}

function Panel({ title, action, children }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden min-w-0">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-100 bg-slate-50/60">
        <h2 className="text-[13px] font-bold text-slate-800">{title}</h2>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export default function ContractDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const currentUser = useAppStore((state) => state.currentUser);
  const hasPermission = useAppStore((state) => state.hasPermission);
  // Matches ContractViewSet.permission_map["write"]: manage_contracts OR manage_deals.
  const canManageContracts = hasPermission('manage_contracts') || hasPermission('manage_deals');
  const moreMenuRef = useRef(null);
  const { customers: erpCustomers = [] } = useERP();
  const actor = currentUser?.name || currentUser?.fullName || 'CRM User';
  const [record, setRecord] = useState({ contract: null, deal: null, loading: true });
  const [project, setProject] = useState(null);
  const [tab, setTab] = useState('Overview');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [form, setForm] = useState({});
  const [renew, setRenew] = useState({ startDate: '', endDate: '', amount: '' });
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityType, setActivityType] = useState('Note Added');
  const [activityTitle, setActivityTitle] = useState('');
  const [activityDetails, setActivityDetails] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  const [openClause, setOpenClause] = useState(-1);
  const [termsOpen, setTermsOpen] = useState(false);
  const [termsForm, setTermsForm] = useState([]);

  // Upgradation Scope: Dual E-Signatures & Workflow Status (§2.1.3 & §2.1.4)
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const [sigRole, setSigRole] = useState('client');
  const [sigMode, setSigMode] = useState('draw'); // 'draw' | 'upload'
  const [uploadedSigImage, setUploadedSigImage] = useState(null);
  const [sigImageName, setSigImageName] = useState('');
  const [sigName, setSigName] = useState('');
  const [sigEmail, setSigEmail] = useState('');
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);
  const isDrawing = useRef(false);

  const [workflowModalOpen, setWorkflowModalOpen] = useState(false);
  const [targetWorkflowStatus, setTargetWorkflowStatus] = useState('Accepted');
  const [declineReason, setDeclineReason] = useState('');

  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [targetEmail, setTargetEmail] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const getCanvasCoordinates = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    if (e.touches && e.touches[0]) {
      return {
        x: e.touches[0].clientX - rect.left,
        y: e.touches[0].clientY - rect.top,
      };
    }
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const startDrawing = (e) => {
    isDrawing.current = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { x, y } = getCanvasCoordinates(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const draw = (e) => {
    if (!isDrawing.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { x, y } = getCanvasCoordinates(e);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const stopDrawing = () => {
    isDrawing.current = false;
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const handleImageFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file (PNG, JPG, SVG, WebP).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Signature image size should be less than 5MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      setUploadedSigImage(event.target.result);
      setSigImageName(file.name);
      setError('');
    };
    reader.onerror = () => {
      setError('Failed to read signature image.');
    };
    reader.readAsDataURL(file);
  };

  const openSigModal = (role, mode = 'draw') => {
    setSigRole(role);
    setSigMode(mode);
    setSigName(
      role === 'company'
        ? (currentUser?.name || currentUser?.fullName || actor || '')
        : (record?.contract?.customer || record?.deal?.client || '')
    );
    setSigEmail(
      role === 'company'
        ? (currentUser?.email || '')
        : (record?.deal?.email || '')
    );
    setUploadedSigImage(null);
    setSigImageName('');
    setSigModalOpen(true);
    setError('');
    setTimeout(() => clearCanvas(), 50);
  };

  const submitSignature = async (e) => {
    e.preventDefault();
    let finalSignature = null;
    if (sigMode === 'upload') {
      if (!uploadedSigImage) {
        setError('Please select or upload a signature image file.');
        return;
      }
      finalSignature = uploadedSigImage;
    } else {
      const canvas = canvasRef.current;
      if (!canvas) return;
      finalSignature = canvas.toDataURL('image/png');
    }

    setBusy(true);
    try {
      await captureContractSignature(id, {
        role: sigRole,
        signatory_type: sigRole,
        signature: finalSignature,
        signatoryName: sigName || (sigRole === 'company' ? actor : (record?.contract?.customer || 'Client Signatory')),
        signatoryEmail: sigEmail,
      });
      await useCrmStore.getState().refresh('contracts').catch(() => {});
      setNotice(`Successfully recorded ${sigRole === 'client' ? 'Client' : 'Company'} e-signature.`);
      setSigModalOpen(false);
      clearCanvas();
      setUploadedSigImage(null);
      setSigImageName('');
      refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const openWorkflow = (status) => {
    setTargetWorkflowStatus(status);
    setDeclineReason('');
    setFormError('');
    setWorkflowModalOpen(true);
  };

  const closeWorkflow = () => {
    if (busy) return;
    setWorkflowModalOpen(false);
    setDeclineReason('');
    setFormError('');
  };

  const submitWorkflow = async (e) => {
    e.preventDefault();
    if (busy) return;
    const isDecline = targetWorkflowStatus === 'Declined';
    const reason = declineReason.trim();
    if (isDecline && !reason) {
      setFormError('Enter a reason for declining this contract.');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      // A rejection reason only ever accompanies a decline -- never resend a
      // stale reason typed earlier when accepting.
      await updateContractWorkflowStatus(id, isDecline
        ? { status: targetWorkflowStatus, rejectionReason: reason }
        : { status: targetWorkflowStatus });
      await useCrmStore.getState().refresh('contracts').catch(() => {});
      setNotice(`Contract status updated to ${targetWorkflowStatus}.`);
      setWorkflowModalOpen(false);
      setDeclineReason('');
      refresh();
    } catch (err) {
      setFormError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (isDownloadingPdf || !contract) return;
    setIsDownloadingPdf(true);
    try {
      await downloadContractAsPdf({ ...contract, status: displayStatus }, deal);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const openEmailModal = () => {
    setTargetEmail(record?.deal?.email || record?.contract?.customerEmail || '');
    setFormError('');
    setEmailModalOpen(true);
  };

  const submitEmailDispatch = async (e) => {
    e.preventDefault();
    const recipient = targetEmail.trim();
    if (!recipient || emailLoading) return;
    setEmailLoading(true);
    setFormError('');
    try {
      const result = await sendContractEmail(id, recipient);
      if (result && result.success === false) {
        throw new Error(result.message || 'The contract email could not be sent.');
      }
      await useCrmStore.getState().refresh('contracts').catch(() => {});
      setNotice(result?.message || `Contract emailed to ${recipient}.`);
      setEmailModalOpen(false);
      refresh();
    } catch (err) {
      // Keep the modal open so the user sees why delivery failed (SMTP etc.).
      setFormError(describeError(err) || 'The contract email could not be sent.');
    } finally {
      setEmailLoading(false);
    }
  };

  function refresh({ keepError = false } = {}) {
    try {
      const found = findContract(id);
      setRecord({ contract: found.contract, deal: found.deal, loading: false });
      try {
        const projects = loadProjects();
        const linked = found.deal
          ? projects.find((item) => String(item.sourceDealId) === String(found.deal.id) || String(item.id) === String(found.deal.projectId))
          : null;
        setProject(linked || null);
      } catch { setProject(null); }
      // Store-driven re-reads keep the current error: a failed update rolls
      // the store back, which would otherwise wipe the message it just set.
      if (!keepError) setError('');
    } catch (failure) { setRecord({ contract: null, deal: null, loading: false }); setError(describeError(failure)); }
  }

  // Contracts, deals and projects live in the CRM store; re-read whenever they change.
  const storeContracts = useCrmStore((s) => s.contracts);
  const storeDeals = useCrmStore((s) => s.deals);
  const storeProjects = useCrmStore((s) => s.projects);
  useEffect(() => { refresh({ keepError: true }); }, [id, storeContracts, storeDeals, storeProjects]);

  // The deal's activity feed is its own endpoint (`/crm/deals/{id}/activities/`).
  const [dealActivities, setDealActivities] = useState([]);
  const activityDealId = record.contract?.dealId;
  const loadActivities = useCallback(async () => {
    setDealActivities(activityDealId ? await pullDealActivities(activityDealId) : []);
  }, [activityDealId]);
  useEffect(() => {
    loadActivities();
    window.addEventListener('crm:data-updated', loadActivities);
    return () => window.removeEventListener('crm:data-updated', loadActivities);
  }, [loadActivities]);

  const { contract, deal } = record;
  const displayStatus = contract ? getContractDisplayStatus(contract) : '';
  const attachments = contract?.attachments || [];
  const activities = useMemo(() => {
    const list = [...dealActivities];
    const logged = (item) => Boolean(contract?.contractNumber) && String(item.title || '').includes(contract.contractNumber);
    if (contract?.contractNumber && !list.some(logged)) {
      list.push({
        id: `contract-created-${contract.id}`,
        activityType: 'Contract Created',
        title: `Contract ${contract.contractNumber} created.`,
        description: contract.description || '',
        actor: contract.createdBy || 'CRM User',
        timestamp: contract.createdAt,
        type: 'contract-created',
      });
    }
    return list;
  }, [dealActivities, contract]);
  const relatedCount = Number(Boolean(contract?.customer)) + Number(Boolean(deal)) + Number(deal?.leadId != null) + Number(Boolean(project));

  const availableCustomers = useMemo(() => {
    const map = new Map();
    (erpCustomers || []).forEach((c) => {
      const name = c.name || c.companyName || c.company || '';
      if (name) map.set(name.toLowerCase(), { id: c.id, name, code: c.code || c.customerCode || '' });
    });
    const cName = record?.contract?.customer || form?.customer || '';
    if (cName && !map.has(cName.toLowerCase())) {
      map.set(cName.toLowerCase(), { id: record?.contract?.customerId || '', name: cName, code: '' });
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [erpCustomers, record, form?.customer]);

  const tabs = useMemo(() => [
    { name: 'Overview' },
    { name: 'Documents', count: attachments.length },
    { name: 'Activities', count: activities.length },
    { name: 'Terms & Conditions' },
    { name: 'Related', count: relatedCount },
  ], [attachments.length, activities.length, relatedCount]);

  if (record.loading) return <div className="card p-8"><h1 className="font-bold">Loading contract…</h1></div>;
  if (!contract) return (
    <div className="card p-8 space-y-3">
      <FileText size={28} className="text-blue-600" />
      <h1 className="font-bold">{error || 'Contract not found'}</h1>
      <Link className="btn-outline btn-sm" to="/crm/contracts"><ArrowLeft size={14} /> Back to Contracts</Link>
    </div>
  );

  function openEdit() {
    setFormError('');
    setForm({
      customer: contract.customer || '', contractType: contract.contractType || '',
      amount: contract.amount ?? '', startDate: contract.startDate || '', endDate: contract.endDate || '',
      template: contract.template || '', description: contract.description || '',
      terms: contract.terms || '', status: contract.status || 'Active',
    });
    setEditOpen(true);
  }

  async function submitEdit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError('');
    try {
      await updateContract(contract.dealId, contract.id, form);
      setEditOpen(false);
      setNotice(`Contract ${contract.contractNumber} updated successfully.`);
      refresh();
    } catch (failure) { setFormError(describeError(failure)); }
    finally { setBusy(false); }
  }

  function closeMoreMenu() {
    moreMenuRef.current?.removeAttribute('open');
  }

  function openCloseContract() {
    closeMoreMenu();
    setFormError('');
    setCloseOpen(true);
  }

  async function handleClose() {
    if (busy) return;
    setBusy(true);
    setFormError('');
    try {
      await updateContract(contract.dealId, contract.id, { status: 'Closed' });
      // Pull the server copy so the header badge, Overview status and the
      // contracts list all show the persisted status.
      await useCrmStore.getState().refresh('contracts').catch(() => {});
      await appendDealActivity(contract.dealId, `Contract ${contract.contractNumber} closed.`);
      setCloseOpen(false);
      setNotice(`Contract ${contract.contractNumber} closed.`);
      refresh();
    } catch (failure) {
      setFormError(describeError(failure) || 'The contract could not be closed.');
    } finally {
      setBusy(false);
    }
  }

  function openRenew() {
    if (!canRenewContract) return;
    setFormError('');
    setRenew({ startDate: contract.endDate || '', endDate: '', amount: contract.amount ?? '' });
    setRenewOpen(true);
  }

  async function submitRenew(event) {
    event.preventDefault();
    if (busy || !canRenewContract) return;
    setFormError('');
    if (!contract.dealId || !deal) {
      setFormError('This contract is not linked to a deal, so it cannot be renewed. Link it to a deal first.');
      return;
    }
    if (!renew.startDate || !renew.endDate) {
      setFormError('New start date and end date are required.');
      return;
    }
    if (renew.endDate <= renew.startDate) {
      setFormError('New end date must be after the new start date.');
      return;
    }
    setBusy(true);
    let renewed = null;
    try {
      renewed = await createContract({
        dealId: contract.dealId, customerId: contract.customerId, customer: contract.customer, contractType: contract.contractType,
        amount: renew.amount, startDate: renew.startDate, endDate: renew.endDate,
        description: contract.description, terms: contract.terms, template: contract.template,
        status: 'Active',
      });
    } catch (failure) {
      setFormError(describeError(failure) || 'The renewal could not be created.');
      setBusy(false);
      return;
    }
    try {
      await updateContract(contract.dealId, contract.id, { status: 'Closed' });
    } catch (closeFailure) {
      // Renewal is all-or-nothing: without closing the original, undo the new
      // contract so two active contracts never cover the same deal.
      const reason = describeError(closeFailure) || 'unknown error';
      try {
        await deleteContract(contract.dealId, renewed.id);
        setFormError(`Renewal cancelled: the original contract could not be closed (${reason}). No changes were saved.`);
      } catch {
        setRenewOpen(false);
        setError(`Renewal ${renewed.contractNumber} was created, but ${contract.contractNumber} could not be closed (${reason}). Close ${contract.contractNumber} manually to avoid two active contracts.`);
        refresh({ keepError: true });
      }
      setBusy(false);
      return;
    }
    await appendDealActivity(contract.dealId, `Contract ${contract.contractNumber} renewed as ${renewed.contractNumber}.`);
    setRenewOpen(false);
    setBusy(false);
    setNotice(`Contract renewed as ${renewed.contractNumber}.`);
    navigate(`/crm/contracts/${encodeURIComponent(renewed.id)}`);
  }

  async function handleDelete() {
    try {
      await deleteContract(contract.dealId, contract.id);
      navigate('/crm/contracts');
    } catch (failure) { setError(describeError(failure)); }
  }

  async function uploadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('Choose a file smaller than 25 MB.');
      // Stored as an uploaded file; the contract keeps only the reference.
      const fileId = await uploadFileToBackend(file, file.name, 'contract');
      if (!fileId) throw new Error('Sign in to attach documents.');
      await updateContract(contract.dealId, contract.id, {
        attachments: [...attachments, { id: fileId, fileId, name: file.name, size: file.size, mimeType: file.type, uploadedBy: actor, createdAt: new Date().toISOString() }],
      });
      setNotice(`Document ${file.name} attached.`);
      refresh();
    } catch (failure) { setError(describeError(failure)); }
  }

  async function submitActivity(event) {
    event.preventDefault();
    if (busy) return;
    const title = activityTitle.trim();
    if (!title) { setFormError('Enter an activity title.'); return; }
    setBusy(true);
    setFormError('');
    try {
      await addDealActivity(contract.dealId, { activityType, title, description: activityDetails.trim(), actor });
      setActivityOpen(false);
      setActivityTitle('');
      setActivityDetails('');
      setActivityType('Note Added');
      setTab('Activities');
      setNotice('Activity added.');
      refresh();
    } catch (failure) { setFormError(describeError(failure)); }
    finally { setBusy(false); }
  }

  const clauses = [];
  for (const rawLine of (contract.terms || '').split('\n').filter((text) => text.trim())) {
    const line = rawLine.trim();
    const separator = line.indexOf(':');
    if (separator > 0 && separator < 60 && !/^\s/.test(rawLine)) {
      clauses.push({ heading: line.slice(0, separator).replace(/^\d+[.)]\s*/, '').trim(), body: line.slice(separator + 1).trim() });
    } else if (clauses.length) {
      clauses[clauses.length - 1].body += `\n${line}`;
    } else {
      clauses.push({ heading: 'General Terms', body: line });
    }
  }

  function editTerms() {
    setFormError('');
    setTermsForm(clauses.length ? clauses.map((clause) => ({ ...clause })) : ['Payment Terms', 'Delivery Terms', 'Warranty', 'Support / SLA', 'Cancellation'].map((heading) => ({ heading, body: '' })));
    setTermsOpen(true);
  }

  async function saveTerms(event) {
    event.preventDefault();
    try {
      if (termsForm.some((clause) => !clause.heading.trim() || !clause.body.trim() || /[:\n]/.test(clause.heading))) throw new Error('Enter a heading without colons and the full terms for every row.');
      await updateContract(contract.dealId, contract.id, { terms: termsForm.map((clause) => `${clause.heading.trim()}: ${clause.body.trim().replace(/\n/g, '\n  ')}`).join('\n') });
      setTermsOpen(false);
      setOpenClause(-1);
      setNotice('Terms & Conditions updated.');
      refresh();
    } catch (failure) { setFormError(describeError(failure)); }
  }

  function fileType(file) {
    return (file.name?.split('.').pop() || file.mimeType?.split('/').pop() || 'File').toUpperCase();
  }

  async function removeAttachment(attachmentId) {
    try {
      await updateContract(contract.dealId, contract.id, { attachments: attachments.filter((item) => item.id !== attachmentId) });
      refresh();
    } catch (failure) { setError(describeError(failure)); }
  }

  const clientSigValue = contract.clientSignature || contract.client_signature;
  const companySigValue = contract.companySignature || contract.company_signature;
  const signedCount = Number(Boolean(clientSigValue)) + Number(Boolean(companySigValue));
  const isTerminalStatus = /^(closed|cancelled)$/i.test(contract.status || '');
  const workflowLocked = /^(accepted|declined|cancelled|closed)$/i.test(contract.status || '');
  const canCloseContract = canManageContracts && !isTerminalStatus;
  const isRenewBlockedStatus = /^(closed|cancelled|declined)$/i.test(contract.status || '');
  const canRenewContract = canManageContracts && !isRenewBlockedStatus && Boolean(contract.dealId);
  const renewTitle = canRenewContract
    ? 'Renew this contract'
    : !canManageContracts
      ? 'You do not have permission to renew contracts'
      : isRenewBlockedStatus
        ? `Contract is ${contract.status}`
        : 'Link this contract to a deal before renewing';

  const infoRows = [
    ['Contract Number', contract.contractNumber],
    ['Contract Type', contract.contractType],
    ['Customer', contract.customer],
    ['Deal', deal ? <Link className="text-primary hover:underline" to={`/crm/deals?deal=${encodeURIComponent(deal.id)}`}>{deal.dealNumber || deal.id} — {deal.name}</Link> : '—'],
    ['Template', contract.template || '—'],
    ['Start Date', formatContractDate(contract.startDate)],
    ['End Date', formatContractDate(contract.endDate)],
    ['Term Duration', getContractDurationLabel(contract.startDate, contract.endDate)],
    ['Contract Value', formatContractMoney(contract.amount)],
    ['Status', displayStatus],
    ['Created By', contract.createdBy || 'CRM User'],
    ['Created On', formatContractDate(contract.createdAt)],
    ['Description', contract.description || '—'],
  ];

  return (
    <div className="contract-detail-page space-y-4 pb-6">
      <Link to="/crm/contracts" className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:underline">
        <ArrowLeft size={13} /> Back to Contracts
      </Link>

      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">{error}</p>}

      <div className="card contract-detail-header p-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex gap-3 min-w-0">
            <div className="min-w-0">
              <h1 className="contract-page-title">Contract Detail</h1>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-bold text-slate-900">{contract.contractNumber}</p>
                <span className={`inline-block rounded-full px-2 py-1 text-[11px] font-semibold ${statusTone(displayStatus)}`}>{displayStatus}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{contract.contractType} • {contract.customer}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button type="button" className="btn-primary btn-sm" onClick={() => openSigModal('client', 'draw')}><PenTool size={14} /> E-Sign</button>
            <button type="button" className="btn-outline btn-sm" onClick={openEmailModal}><Mail size={14} /> Email</button>
            {canManageContracts && (
              <>
                <button type="button" className="btn-sm bg-emerald-600 hover:bg-emerald-700 text-white font-medium rounded-lg flex items-center gap-1.5 px-3 py-1.5 cursor-pointer text-xs disabled:opacity-50 disabled:cursor-not-allowed" disabled={workflowLocked} title={workflowLocked ? `Contract is already ${contract.status}` : 'Accept contract'} onClick={() => openWorkflow('Accepted')}><Check size={14} /> Accept</button>
                <button type="button" className="btn-sm bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-medium rounded-lg flex items-center gap-1.5 px-3 py-1.5 cursor-pointer text-xs disabled:opacity-50 disabled:cursor-not-allowed" disabled={workflowLocked} title={workflowLocked ? `Contract is already ${contract.status}` : 'Decline contract'} onClick={() => openWorkflow('Declined')}><XCircle size={14} /> Decline</button>
              </>
            )}
            <button
              type="button"
              className="btn-outline btn-sm"
              disabled={isDownloadingPdf}
              onClick={handleDownloadPdf}
              title="Download Contract PDF"
            >
              {isDownloadingPdf ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {isDownloadingPdf ? 'Generating…' : 'Download PDF'}
            </button>
            <button
              type="button"
              className="btn-outline btn-sm"
              onClick={() => printContract(contract, deal)}
              title="Open print preview"
            >
              <Printer size={14} /> Print
            </button>
            <details className="relative" ref={moreMenuRef}>
              <summary className="btn-outline btn-sm cursor-pointer list-none"><MoreHorizontal size={15} /> More</summary>
              <div className="absolute z-10 top-full right-0 mt-1.5 w-48 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 text-xs">
                <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2 hover:bg-slate-50 text-left" onClick={() => { closeMoreMenu(); openEdit(); }}><Pencil size={14} /> Edit Contract</button>
                {canRenewContract && (
                  <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2 hover:bg-slate-50 text-left" onClick={() => { closeMoreMenu(); openRenew(); }}><RefreshCw size={14} /> Renew Contract</button>
                )}
                {canCloseContract && (
                  <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2 hover:bg-slate-50 text-left" onClick={openCloseContract}><CheckCircle2 size={14} /> Close Contract</button>
                )}
                <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2 hover:bg-rose-50 text-rose-600 text-left" onClick={() => { closeMoreMenu(); setDeleteOpen(true); }}><Trash2 size={14} /> Delete Contract</button>
              </div>
            </details>
          </div>
        </div>


        {tab === 'Overview' && <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            ['Contract Value', formatContractMoney(contract.amount), contract.contractType || 'Agreement'],
            ['Start Date', formatContractDate(contract.startDate), getContractDurationLabel(contract.startDate, contract.endDate) !== '—' ? `Term: ${getContractDurationLabel(contract.startDate, contract.endDate)}` : 'Effective date'],
            ['End Date', formatContractDate(contract.endDate), getRemainingDaysLabel(contract.endDate, displayStatus)],
            ['Execution Status', `${signedCount} / 2 Signed`, signedCount === 2 ? 'Fully executed' : 'Awaiting signatures'],
          ].map(([label, value, hint]) => (
            <div key={label} className="rounded-xl border border-slate-200 px-4 py-3 text-center">
              <p className="text-[11px] text-slate-400">{label}</p>
              <p className="mt-1 text-sm font-bold text-slate-900">{value}</p>
              <p className="mt-0.5 text-[11px] text-slate-500">{hint}</p>
            </div>
          ))}
        </div>}
      </div>

      <div className="card contract-detail-content">
        <div className="flex overflow-x-auto scrollbar-none gap-1 px-4 border-b border-slate-100" role="tablist" aria-label="Contract sections">
          {tabs.map(({ name, count }) => (
            <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
              className={`inline-flex shrink-0 lg:shrink items-center gap-1.5 px-3 py-3 text-xs whitespace-nowrap border-b-2 ${tab === name ? 'text-primary border-primary font-semibold' : 'text-slate-500 border-transparent'}`}>
              {name}{count != null && <span className="text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">{count}</span>}
            </button>
          ))}
        </div>

        <div className="p-4">
          {tab === 'Overview' && (
            <div className="grid grid-cols-1 xl:grid-cols-[1.4fr_1fr] gap-4">
              <Panel title="Contract Information">
                <dl className="grid gap-4 text-xs sm:grid-cols-2">
                  {infoRows.map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-[11px] text-slate-400">{label}</dt>
                      <dd className="mt-1 font-semibold text-slate-700 break-words">{value || '—'}</dd>
                    </div>
                  ))}
                </dl>
              </Panel>
              <div className="grid gap-4 content-start">
                <Panel title="Dual E-Signatures (In-App Capture)" action={
                  <div className="flex items-center gap-1.5">
                    <button type="button" className="btn-outline btn-sm text-[11px] gap-1" onClick={() => openSigModal('client', 'upload')}>
                      <Upload size={12} /> Upload Sign Image
                    </button>
                    <button type="button" className="btn-primary btn-sm text-[11px] gap-1" onClick={() => openSigModal('client', 'draw')}>
                      <PenTool size={12} /> Draw Signature
                    </button>
                  </div>
                }>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {/* Client Signature */}
                    {(() => {
                      const clientSig = contract.clientSignature || contract.client_signature;
                      const clientSigner = contract.clientSignedBy || contract.client_signed_by;
                      const isSigned = Boolean(clientSig);
                      return (
                        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/50 flex flex-col justify-between">
                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <span className="font-semibold text-slate-700">Client Signature</span>
                              <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${isSigned ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                                {isSigned ? 'Signed' : 'Awaiting Sign'}
                              </span>
                            </div>
                            {isSigned ? (
                              <div className="bg-white border border-slate-200 rounded-lg p-2 h-20 flex items-center justify-center overflow-hidden">
                                <img src={clientSig} alt="Client Signature" className="max-h-full object-contain" />
                              </div>
                            ) : (
                              <div className="bg-white/80 border border-dashed border-slate-300 rounded-lg h-20 flex flex-col items-center justify-center text-slate-400">
                                <PenTool size={16} />
                                <span className="text-[11px] mt-1">Pending client signature</span>
                              </div>
                            )}
                            {clientSigner && (
                              <p className="mt-1 text-[11px] text-slate-400 truncate">Signatory: <span className="text-slate-600 font-medium">{clientSigner}</span></p>
                            )}
                          </div>
                          <div className="mt-2.5 pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => openSigModal('client', 'draw')}
                              className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <PenTool size={11} />
                              <span>{isSigned ? 'Re-draw Sign' : '+ Draw Sign'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openSigModal('client', 'upload')}
                              className="text-[11px] font-semibold text-emerald-600 hover:text-emerald-800 hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <Upload size={11} />
                              <span>{isSigned ? 'Change Image' : '+ Upload Image'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Company Signature */}
                    {(() => {
                      const companySig = contract.companySignature || contract.company_signature;
                      const companySigner = contract.companySignedBy || contract.company_signed_by;
                      const isSigned = Boolean(companySig);
                      return (
                        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/50 flex flex-col justify-between">
                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <span className="font-semibold text-slate-700">Company Signature</span>
                              <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${isSigned ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                                {isSigned ? 'Signed' : 'Awaiting Sign'}
                              </span>
                            </div>
                            {isSigned ? (
                              <div className="bg-white border border-slate-200 rounded-lg p-2 h-20 flex items-center justify-center overflow-hidden">
                                <img src={companySig} alt="Company Signature" className="max-h-full object-contain" />
                              </div>
                            ) : (
                              <div className="bg-white/80 border border-dashed border-slate-300 rounded-lg h-20 flex flex-col items-center justify-center text-slate-400">
                                <PenTool size={16} />
                                <span className="text-[11px] mt-1">Pending company authorization</span>
                              </div>
                            )}
                            {companySigner && (
                              <p className="mt-1 text-[11px] text-slate-400 truncate">Signatory: <span className="text-slate-600 font-medium">{companySigner}</span></p>
                            )}
                          </div>
                          <div className="mt-2.5 pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => openSigModal('company', 'draw')}
                              className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <PenTool size={11} />
                              <span>{isSigned ? 'Re-draw Sign' : '+ Draw Sign'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openSigModal('company', 'upload')}
                              className="text-[11px] font-semibold text-emerald-600 hover:text-emerald-800 hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <Upload size={11} />
                              <span>{isSigned ? 'Change Image' : '+ Upload Image'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {contract.status === 'Declined' && (
                    <div className="mt-3 p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs">
                      <strong>Contract Declined:</strong> {contract.rejectionReason || 'No reason specified'}
                    </div>
                  )}
                </Panel>

                <Panel title="Summary">
                  <p className="text-xs leading-7 whitespace-pre-wrap break-words text-slate-600">{contract.description || 'No summary recorded.'}</p>
                </Panel>
                <Panel title="Quick Actions">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button type="button" className="btn-outline btn-sm justify-start" disabled={isDownloadingPdf} onClick={handleDownloadPdf}>
                      {isDownloadingPdf ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                      {isDownloadingPdf ? 'Generating…' : 'Download PDF'}
                    </button>
                    <button type="button" className="btn-outline btn-sm justify-start" onClick={() => printContract(contract, deal)}><Printer size={14} /> Print</button>
                    <button type="button" className="btn-outline btn-sm justify-start" onClick={openEmailModal}><Mail size={14} /> Send Email</button>
                    <button type="button" className="btn-outline btn-sm justify-start" onClick={openEdit}><Pencil size={14} /> Edit Contract</button>
                    <button type="button" className="btn-outline btn-sm justify-start disabled:opacity-50 disabled:cursor-not-allowed" disabled={!canRenewContract} title={renewTitle} onClick={openRenew}><RefreshCw size={14} /> Renew Contract</button>
                    <button type="button" className="btn-outline btn-sm justify-start disabled:opacity-50 disabled:cursor-not-allowed" disabled={!canCloseContract} title={canCloseContract ? 'Close this contract' : (isTerminalStatus ? `Contract is already ${contract.status}` : 'You do not have permission to close contracts')} onClick={openCloseContract}><X size={14} /> Close Contract</button>
                  </div>
                </Panel>
              </div>
            </div>
          )}

          {tab === 'Documents' && (
            <Panel title={`Documents (${attachments.length})`} action={
              <label className="btn-primary btn-sm cursor-pointer"><Upload size={14} /> Upload Document<input type="file" className="sr-only" onChange={uploadFile} /></label>
            }>
              {attachments.length === 0 ? (
                <p className="text-center py-8 text-xs text-slate-400">No documents attached yet.</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-100">
                  <table className="w-full min-w-[640px] text-xs">
                    <thead>
                      <tr className="bg-slate-50 text-left text-slate-500">
                        <th className="px-3 py-2.5 font-semibold w-10">#</th>
                        <th className="px-3 py-2.5 font-semibold">File Name</th>
                        <th className="px-3 py-2.5 font-semibold">Type</th>
                        <th className="px-3 py-2.5 font-semibold">Uploaded By</th>
                        <th className="px-3 py-2.5 font-semibold">Date</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attachments.map((file, index) => (
                        <tr key={file.id} className="border-t border-slate-100 hover:bg-slate-50/60">
                          <td className="px-3 py-2.5 text-slate-400">{index + 1}</td>
                          <td className="px-3 py-2.5 font-semibold text-slate-700 max-w-[260px] truncate">{file.name}</td>
                          <td className="px-3 py-2.5 text-slate-500">{fileType(file)}</td>
                          <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">{file.uploadedBy || 'Not recorded'}</td>
                          <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">{formatContractDate(file.createdAt)}</td>
                          <td className="px-3 py-2.5">
                            <div className="flex justify-end gap-1.5">
                              <a className="p-2 rounded-lg border border-slate-200 text-blue-600 hover:bg-blue-50" href={resolveFileUrl(file.url || file.data)} download={file.name} target="_blank" rel="noreferrer" title="Download"><Download size={14} /></a>
                              <button type="button" className="p-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50" title="Remove" onClick={() => removeAttachment(file.id)}><Trash2 size={14} /></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="mt-3 text-[11px] text-slate-400">Maximum file size: 25 MB.</p>
            </Panel>
          )}

          {tab === 'Activities' && (
            <Panel title="Activities" action={
              <button type="button" className="btn-primary btn-sm" onClick={() => { setFormError(''); setActivityOpen(true); }}><Plus size={14} /> Add Activity</button>
            }>
              <ContractActivitiesTimeline activities={activities} />
            </Panel>
          )}

          {tab === 'Terms & Conditions' && (
            <Panel title="Terms & Conditions" action={
              <button type="button" className="btn-outline btn-sm" onClick={editTerms}><Pencil size={13} /> Edit</button>
            }>
              {clauses.length === 0 ? (
                <p className="text-center py-8 text-xs text-slate-400">No terms recorded.</p>
              ) : (
                <ol className="contract-terms-list">
                  {clauses.map((clause, index) => (
                    <li key={index}>
                      <button type="button" onClick={() => setOpenClause(openClause === index ? -1 : index)}
                        aria-expanded={openClause === index} aria-controls={`contract-clause-${index}`}
                        className="contract-term-row">
                        <span className="contract-term-number">{index + 1}.</span>
                        <span className="contract-term-heading">{clause.heading}</span>
                        <span className="contract-term-summary">{clause.body}</span>
                        <ChevronDown size={14} className={`text-slate-400 shrink-0 transition-transform ${openClause === index ? 'rotate-180' : ''}`} />
                      </button>
                      {openClause === index && (
                        <p id={`contract-clause-${index}`} className="contract-term-body">{clause.body}</p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          )}

          {tab === 'Related' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-blue-50 text-blue-600"><UserRound size={20} /></span>
                <p className="mt-3 text-[11px] text-slate-400">Customer</p>
                <p className="mt-1 text-sm font-bold text-slate-800 break-words">{contract.customer}</p>
                <p className="mt-1 text-[11px] text-slate-400">{deal?.dealNumber || deal?.id || ''}</p>
                <button type="button" className="btn-outline btn-sm w-full mt-4" onClick={() => setCustomerOpen(true)}>View Customer</button>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-5 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-amber-50 text-amber-600"><Handshake size={20} /></span>
                <p className="mt-3 text-[11px] text-slate-400">Deal</p>
                <p className="mt-1 text-sm font-bold text-slate-800">{deal?.dealNumber || deal?.id || 'Not linked'}</p>
                <p className="mt-1 text-[11px] text-slate-400">{deal?.name || ''}</p>
                <p className="mt-1 text-[11px] text-slate-400">Value: {deal ? formatContractMoney(deal.price) : '—'} • Stage: {deal?.stage || '—'}</p>
                {deal ? (
                  <Link className="btn-outline btn-sm w-full mt-4" to={`/crm/deals?deal=${encodeURIComponent(deal.id)}`}>View Deal</Link>
                ) : (
                  <button type="button" className="btn-outline btn-sm w-full mt-4" disabled>View Deal</button>
                )}
              </div>
              {hasPlanFeature('projects', useAppStore.getState().planFeatures) && (
                <div className="rounded-xl border border-slate-200 bg-white p-5 text-center">
                  <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-purple-50 text-purple-600"><FolderOpen size={20} /></span>
                  <p className="mt-3 text-[11px] text-slate-400">Project</p>
                  <p className="mt-1 text-sm font-bold text-slate-800">{project?.projectNumber || 'Not created'}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{project?.name || ''}</p>
                  <p className="mt-1 text-[11px] text-slate-400">Status: {project?.status || '—'}</p>
                  {project ? (
                    <Link className="btn-outline btn-sm w-full mt-4" to={`/crm/projects/${encodeURIComponent(project.id)}`}>View Project</Link>
                  ) : (
                    <button type="button" className="btn-outline btn-sm w-full mt-4" disabled>View Project</button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <Modal isOpen={termsOpen} onClose={() => setTermsOpen(false)} title="Edit Terms & Conditions" size="lg">
        <form onSubmit={saveTerms} className="contract-terms-form">
          {termsForm.map((clause, index) => <fieldset key={index}>
            <legend>Clause {index + 1}</legend>
            <label>Heading<input required maxLength={59} value={clause.heading} onChange={(event) => setTermsForm(termsForm.map((item, position) => position === index ? { ...item, heading: event.target.value } : item))} /></label>
            <label>Terms<textarea required rows={3} value={clause.body} onChange={(event) => setTermsForm(termsForm.map((item, position) => position === index ? { ...item, body: event.target.value } : item))} /></label>
            <button type="button" className="contract-remove-clause" aria-label={`Remove clause ${index + 1}`} onClick={() => setTermsForm(termsForm.filter((_, position) => position !== index))}><Trash2 size={13} />Remove clause</button>
          </fieldset>)}
          <button type="button" className="btn-outline btn-sm" onClick={() => setTermsForm([...termsForm, { heading: '', body: '' }])}><Plus size={14} />Add Clause</button>
          {formError && <p role="alert" className="text-xs text-rose-600">{formError}</p>}
          <div className="contract-terms-footer"><button type="button" className="btn-outline" onClick={() => setTermsOpen(false)}>Cancel</button><button type="submit" className="btn-primary">Save Terms</button></div>
        </form>
      </Modal>

      <Modal isOpen={editOpen} onClose={() => !busy && setEditOpen(false)} title={`Edit ${contract.contractNumber}`} subtitle="Update contract details" size="lg">
        <form onSubmit={submitEdit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1.5 font-semibold text-slate-600">
              Contract Type *
              <select required value={form.contractType || ''} onChange={(e) => setForm({ ...form, contractType: e.target.value })}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
                <option value="">Select type</option>
                {CONTRACT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              Status
              <select value={form.status || 'Active'} onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
                {['Draft', 'Active', 'Closed', 'Cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              Customer *
              <select required value={form.customerId || form.customer || ''} onChange={(e) => {
                const val = e.target.value;
                const found = availableCustomers.find((c) => String(c.id) === val || c.name === val);
                setForm({ ...form, customer: found ? found.name : val, customerId: found ? found.id : (form.customerId || '') });
              }} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
                <option value="">Select customer</option>
                {availableCustomers.map((cust) => <option key={cust.id || cust.name} value={cust.id || cust.name}>{cust.name}{cust.code ? ` (${cust.code})` : ''}</option>)}
              </select>

            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              Contract Value *
              <input type="number" required min="0" step="0.01" value={form.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              Start Date *
              <input type="date" required value={form.startDate || ''} onChange={(e) => setForm({ ...form, startDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              End Date *
              <input type="date" required value={form.endDate || ''} onChange={(e) => setForm({ ...form, endDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
            <label className="space-y-1.5 font-semibold text-slate-600 sm:col-span-2">
              Template
              <select value={form.template || ''} onChange={(e) => setForm({ ...form, template: e.target.value })}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
                <option value="">Select template</option>
                {CONTRACT_TEMPLATES.map((template) => <option key={template} value={template}>{template}</option>)}
              </select>
            </label>
          </div>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Description
            <textarea rows={2} value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
          </label>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Terms & Conditions
            <textarea rows={4} value={form.terms || ''} onChange={(e) => setForm({ ...form, terms: e.target.value })}
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
          </label>
          {formError && <p role="alert" className="text-xs text-rose-600">{formError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-outline" disabled={busy} onClick={() => setEditOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={renewOpen} onClose={() => !busy && setRenewOpen(false)} title="Renew Contract" subtitle={`Create a renewal from ${contract.contractNumber}`}>
        <form onSubmit={submitRenew} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1.5 font-semibold text-slate-600">
              New Start Date *
              <input type="date" required value={renew.startDate} onChange={(e) => setRenew({ ...renew, startDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
            <label className="space-y-1.5 font-semibold text-slate-600">
              New End Date *
              <input type="date" required min={renew.startDate ? nextIsoDay(renew.startDate) : undefined} value={renew.endDate} onChange={(e) => setRenew({ ...renew, endDate: e.target.value })} className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
          </div>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Contract Value *
            <input type="number" required min="0" step="0.01" value={renew.amount} onChange={(e) => setRenew({ ...renew, amount: e.target.value })}
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
          </label>
          {formError && <p role="alert" className="text-xs text-rose-600">{formError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-outline" disabled={busy} onClick={() => setRenewOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Renewing…' : 'Renew Contract'}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={closeOpen} onClose={() => !busy && setCloseOpen(false)} title="Close Contract"
        footer={<><button type="button" className="btn-outline" disabled={busy} onClick={() => setCloseOpen(false)}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={handleClose}>{busy ? 'Closing…' : 'Close Contract'}</button></>}>
        <p className="text-xs leading-6 text-slate-600">Close <strong>{contract.contractNumber}</strong>? Closed contracts remain in the list for reference.</p>
        {formError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{formError}</p>}
      </Modal>

      <Modal isOpen={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete Contract"
        footer={<><button type="button" className="btn-outline" onClick={() => setDeleteOpen(false)}>Cancel</button>
          <button type="button" className="btn-danger" onClick={handleDelete}>Delete</button></>}>
        <p className="text-xs leading-6 text-slate-600">Delete <strong>{contract.contractNumber}</strong>? This cannot be undone.</p>
      </Modal>

      <Modal isOpen={activityOpen} onClose={() => !busy && setActivityOpen(false)} title="Add Activity" subtitle={`Record activity for ${contract.contractNumber}`}>
        <form onSubmit={submitActivity} className="space-y-4 text-xs">
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Activity Type
            <select value={activityType} onChange={(e) => setActivityType(e.target.value)}
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400 bg-white">
              {['Note Added', 'Call Completed', 'Meeting', 'Follow-up', 'Email'].map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Title *
            <input required value={activityTitle} onChange={(e) => setActivityTitle(e.target.value)} placeholder="e.g. Contract terms updated"
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
          </label>
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Details
            <textarea rows={3} value={activityDetails} onChange={(e) => setActivityDetails(e.target.value)} placeholder="Additional details…"
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />
          </label>
          {formError && <p role="alert" className="text-xs text-rose-600">{formError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn-outline" disabled={busy} onClick={() => setActivityOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Add Activity'}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={customerOpen} onClose={() => setCustomerOpen(false)} title="Customer Details">
        <dl className="grid gap-4 text-xs">
          {[
            ['Name', contract.customer],
            ['Contact Person', deal?.contactPerson],
            ['Email', deal?.email],
            ['Phone', deal?.phone],
            ['Deal', deal ? `${deal.dealNumber || deal.id} — ${deal.name}` : 'Not linked'],
          ].map(([label, value]) => (
            <div key={label} className="grid grid-cols-[130px_1fr] gap-3">
              <dt className="text-slate-400">{label}</dt>
              <dd className="font-semibold text-slate-700 break-words">{value || 'Not specified'}</dd>
            </div>
          ))}
        </dl>
      </Modal>

      {/* Signature Modal */}
      <Modal isOpen={sigModalOpen} onClose={() => !busy && setSigModalOpen(false)} title="Capture E-Signature" subtitle={`Record legally binding digital signature for ${contract.contractNumber}`}>
        <form onSubmit={submitSignature} className="space-y-4 text-xs">
          <div className="flex gap-2 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setSigRole('client');
                setSigName(record?.contract?.customer || record?.deal?.client || '');
                setSigEmail(record?.deal?.email || '');
              }}
              className={`flex-1 py-1.5 rounded-md font-semibold text-center cursor-pointer ${sigRole === 'client' ? 'bg-white text-primary shadow-xs' : 'text-slate-600'}`}
            >
              Client Signatory
            </button>
            <button
              type="button"
              onClick={() => {
                setSigRole('company');
                setSigName(currentUser?.name || currentUser?.fullName || actor || '');
                setSigEmail(currentUser?.email || '');
              }}
              className={`flex-1 py-1.5 rounded-md font-semibold text-center cursor-pointer ${sigRole === 'company' ? 'bg-white text-primary shadow-xs' : 'text-slate-600'}`}
            >
              Company Authorization
            </button>
          </div>

          {/* Mode Switcher: Draw Pad vs Upload Image */}
          <div className="flex gap-2 p-1 bg-slate-100/80 rounded-lg">
            <button
              type="button"
              onClick={() => setSigMode('draw')}
              className={`flex-1 py-1.5 rounded-md font-semibold text-center cursor-pointer flex items-center justify-center gap-1.5 ${
                sigMode === 'draw' ? 'bg-white text-primary shadow-xs' : 'text-slate-600'
              }`}
            >
              <PenTool size={13} />
              <span>Draw on Pad</span>
            </button>
            <button
              type="button"
              onClick={() => setSigMode('upload')}
              className={`flex-1 py-1.5 rounded-md font-semibold text-center cursor-pointer flex items-center justify-center gap-1.5 ${
                sigMode === 'upload' ? 'bg-white text-primary shadow-xs' : 'text-slate-600'
              }`}
            >
              <Upload size={13} />
              <span>Upload Signature Image</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 font-semibold text-slate-600">
              Signatory Full Name *
              <input required value={sigName} onChange={(e) => setSigName(e.target.value)} placeholder="e.g. John Doe" className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
            <label className="space-y-1 font-semibold text-slate-600">
              Signatory Email
              <input type="email" value={sigEmail} onChange={(e) => setSigEmail(e.target.value)} placeholder="e.g. john@company.com" className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400" />

            </label>
          </div>

          {sigMode === 'draw' ? (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="font-semibold text-slate-600">Draw Signature on Touch/Mouse Pad</span>
                <button type="button" onClick={clearCanvas} className="text-[11px] text-rose-600 hover:underline cursor-pointer">
                  Clear Pad
                </button>
              </div>
              <div className="border border-slate-300 rounded-xl bg-white overflow-hidden shadow-inner flex items-center justify-center">
                <canvas
                  ref={canvasRef}
                  width={450}
                  height={160}
                  onMouseDown={startDrawing}
                  onMouseMove={draw}
                  onMouseUp={stopDrawing}
                  onMouseLeave={stopDrawing}
                  onTouchStart={startDrawing}
                  onTouchMove={draw}
                  onTouchEnd={stopDrawing}
                  className="cursor-crosshair w-full h-[160px] touch-none"
                />
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="font-semibold text-slate-600">Upload Signature Image</span>
                {uploadedSigImage && (
                  <button
                    type="button"
                    onClick={() => { setUploadedSigImage(null); setSigImageName(''); }}
                    className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                  >
                    Remove Image
                  </button>
                )}
              </div>
              {uploadedSigImage ? (
                <div className="border border-slate-200 rounded-xl bg-slate-50 p-4 flex flex-col items-center justify-center">
                  <div className="bg-white border border-slate-200 rounded-lg p-2 max-h-36 max-w-full flex items-center justify-center overflow-hidden mb-2">
                    <img src={uploadedSigImage} alt="Uploaded signature preview" className="max-h-28 object-contain" />
                  </div>
                  <span className="text-[11px] text-slate-500 font-medium truncate max-w-xs">{sigImageName}</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-2 text-xs text-primary font-semibold hover:underline cursor-pointer"
                  >
                    Select different image
                  </button>
                </div>
              ) : (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-slate-300 hover:border-primary/60 rounded-xl p-6 bg-slate-50/50 hover:bg-slate-50 text-center cursor-pointer transition flex flex-col items-center justify-center"
                >
                  <div className="w-10 h-10 rounded-full bg-blue-50 text-primary flex items-center justify-center mb-2">
                    <Upload size={18} />
                  </div>
                  <span className="text-xs font-bold text-slate-700">Click to choose signature image</span>
                  <span className="text-[11px] text-slate-400 mt-1">Supports PNG, JPG, JPEG, SVG, WebP (Transparent or white background)</span>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/jpg,image/svg+xml,image/webp"
                className="hidden"
                onChange={handleImageFileChange}
              />
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <button type="button" className="btn-outline" disabled={busy} onClick={() => setSigModalOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving...' : 'Record & Seal Signature'}</button>
          </div>
        </form>
      </Modal>

      {/* Workflow Modal */}
      <Modal isOpen={workflowModalOpen} onClose={closeWorkflow} title={`${targetWorkflowStatus} Contract`} subtitle={`Update formal approval status for ${contract.contractNumber}`}>
        <form onSubmit={submitWorkflow} className="space-y-4 text-xs">
          {targetWorkflowStatus === 'Declined' ? (
            <label className="block space-y-1.5 font-semibold text-slate-600">
              Reason for Declining / Rejection *
              <textarea
                required
                rows={4}
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                placeholder="State the commercial or legal reasons for declining this contract…"
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
              />
            </label>
          ) : (
            <p className="text-slate-600 leading-relaxed">
              Moving contract to <strong>Accepted</strong> confirms that both parties have agreed to the stipulated terms, pricing, and execution schedule.
            </p>
          )}
          {formError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{formError}</p>}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <button type="button" className="btn-outline" disabled={busy} onClick={closeWorkflow}>Cancel</button>
            <button
              type="submit"
              className={`btn-sm font-medium rounded-lg text-white px-4 py-2 ${targetWorkflowStatus === 'Declined' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
              disabled={busy}
            >
              {busy ? 'Updating...' : `Confirm ${targetWorkflowStatus}`}
            </button>
          </div>
        </form>
      </Modal>

      {/* Email Dispatch Modal */}
      <Modal isOpen={emailModalOpen} onClose={() => !emailLoading && setEmailModalOpen(false)} title="Dispatch Contract via Email" subtitle={`Send PDF copy and portal signing link for ${contract.contractNumber}`}>
        <form onSubmit={submitEmailDispatch} className="space-y-4 text-xs">
          <label className="block space-y-1.5 font-semibold text-slate-600">
            Recipient Email Address *
            <input
              type="email"
              required
              value={targetEmail}
              onChange={(e) => setTargetEmail(e.target.value)}
              placeholder="client@acme.com"
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-blue-400"
            />
          </label>
          <p className="text-slate-500 text-[11px]">
            The recipient will receive an email containing contract terms, summary value, and an authenticated link to review and sign.
          </p>
          {contract.emailDispatchedAt && (
            <p className="text-slate-500 text-[11px]">Last emailed: {formatContractDate(contract.emailDispatchedAt)}</p>
          )}
          {formError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{formError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <button type="button" className="btn-outline" disabled={emailLoading} onClick={() => setEmailModalOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={emailLoading || !targetEmail}>
              {emailLoading ? 'Dispatching...' : 'Dispatch Email'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
