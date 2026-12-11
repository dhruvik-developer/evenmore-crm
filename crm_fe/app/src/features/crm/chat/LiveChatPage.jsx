import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  MessageSquare,
  Users,
  Plus,
  Search,
  Send,
  Building2,
  ArrowLeft,
  Info,
  Reply,
  Trash2,
  X,
  Wifi,
  WifiOff,
  Loader2,
  Hash,
} from 'lucide-react';
import { useAppStore } from '../../../stores/appStore';
import { isTenantAdmin } from '../../../utils/navAccess';
import { chatService } from '../../../services/chatService';
import {
  emitChatTyping,
  onRealtime,
  usePresence,
  useRealtimeStatus,
} from '../../../services/realtime';
import CreateGroupModal from './CreateGroupModal';
import NewDirectChatModal from './NewDirectChatModal';
import GroupInfoModal from './GroupInfoModal';

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDayLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

function getDirectPartner(room, currentUserId) {
  if (!room || room.type !== 'direct') return null;
  const parts = room.participants || [];
  return (
    parts.find((p) => String(p.userId) !== String(currentUserId)) ||
    parts[0] ||
    null
  );
}

function getRoomTitle(room, currentUserId) {
  if (!room) return '';
  if (room.type === 'group') return room.name || 'Unnamed Group';
  const partner = getDirectPartner(room, currentUserId);
  return partner?.name || 'Direct Message';
}

export default function LiveChatPage() {
  const currentUser = useAppStore((s) => s.currentUser);
  const currentUserId = currentUser?.id ? String(currentUser.id) : '';
  const canManageGroups = isTenantAdmin(currentUser);
  const realtimeStatus = useRealtimeStatus();
  const [searchParams, setSearchParams] = useSearchParams();

  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [activeRoomId, setActiveRoomId] = useState(() => searchParams.get('room') || '');
  const [messages, setMessages] = useState([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'direct' | 'group'
  const [deptFilter, setDeptFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [typingByRoom, setTypingByRoom] = useState({}); // roomId -> Map/obj userId -> expiresAt

  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [isDirectModalOpen, setIsDirectModalOpen] = useState(false);
  const [isGroupInfoOpen, setIsGroupInfoOpen] = useState(false);

  const messagesEndRef = useRef(null);
  const typingTimerRef = useRef(null);
  const activeRoomIdRef = useRef(activeRoomId);
  activeRoomIdRef.current = activeRoomId;

  const allEmployeeIds = useMemo(
    () => employees.map((e) => String(e.id)),
    [employees]
  );
  const onlineIds = usePresence(allEmployeeIds);

  const loadEmployees = useCallback(async () => {
    try {
      const res = await chatService.listEmployees();
      setEmployees(res?.employees || []);
      setDepartments(res?.departments || []);
    } catch {
      // ignore transient errors
    }
  }, []);

  const loadRooms = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoadingRooms(true);
    try {
      const res = await chatService.listRooms();
      const list = res?.rooms || [];
      setRooms(list);
      setActiveRoomId((prev) => {
        if (prev && list.some((r) => String(r.id) === String(prev))) return prev;
        return prev;
      });
    } finally {
      if (!silent) setLoadingRooms(false);
    }
  }, []);

  const loadMessages = useCallback(async (roomId, { silent = false } = {}) => {
    if (!roomId) {
      setMessages([]);
      return;
    }
    if (!silent) setLoadingMessages(true);
    try {
      const res = await chatService.listMessages(roomId);
      setMessages(res?.messages || []);
    } finally {
      if (!silent) setLoadingMessages(false);
    }
  }, []);

  const markRoomRead = useCallback(async (roomId) => {
    if (!roomId) return;
    try {
      await chatService.markRead(roomId);
      setRooms((prev) =>
        prev.map((r) => (String(r.id) === String(roomId) ? { ...r, unreadCount: 0 } : r))
      );
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadEmployees();
    loadRooms();
  }, [loadEmployees, loadRooms]);

  useEffect(() => {
    if (!activeRoomId) {
      setMessages([]);
      return;
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('room', activeRoomId);
      return next;
    }, { replace: true });
    loadMessages(activeRoomId);
    markRoomRead(activeRoomId);
  }, [activeRoomId, loadMessages, markRoomRead, setSearchParams]);

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeRoomId]);

  // Realtime subscriptions
  useEffect(() => {
    const offActivity = onRealtime('chat:activity', (payload) => {
      const roomId = payload?.roomId ? String(payload.roomId) : '';
      loadRooms({ silent: true });
      if (roomId && roomId === String(activeRoomIdRef.current)) {
        loadMessages(roomId, { silent: true });
        if (String(payload?.senderId) !== currentUserId) {
          markRoomRead(roomId);
        }
      }
    });

    const offRoomChanged = onRealtime('chat:room_changed', (payload) => {
      loadRooms({ silent: true });
      const roomId = payload?.roomId ? String(payload.roomId) : '';
      if (roomId && roomId === String(activeRoomIdRef.current)) {
        loadMessages(roomId, { silent: true });
      }
    });

    const offRead = onRealtime('chat:read', (payload) => {
      const roomId = payload?.roomId ? String(payload.roomId) : '';
      if (!roomId) return;
      setRooms((prev) =>
        prev.map((r) => (String(r.id) === roomId ? { ...r, unreadCount: 0 } : r))
      );
    });

    const offTyping = onRealtime('chat:typing', (payload) => {
      const roomId = payload?.roomId ? String(payload.roomId) : '';
      const userId = payload?.userId ? String(payload.userId) : '';
      if (!roomId || !userId || userId === currentUserId) return;
      setTypingByRoom((prev) => {
        const current = { ...(prev[roomId] || {}) };
        if (payload.isTyping) {
          current[userId] = Date.now() + 4000;
        } else {
          delete current[userId];
        }
        return { ...prev, [roomId]: current };
      });
    });

    return () => {
      offActivity();
      offRoomChanged();
      offRead();
      offTyping();
    };
  }, [currentUserId, loadMessages, loadRooms, markRoomRead]);

  // Prune expired typing indicators
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setTypingByRoom((prev) => {
        let changed = false;
        const next = {};
        for (const [rid, map] of Object.entries(prev)) {
          const filtered = {};
          for (const [uid, exp] of Object.entries(map || {})) {
            if (exp > now) filtered[uid] = exp;
            else changed = true;
          }
          if (Object.keys(filtered).length > 0) next[rid] = filtered;
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => clearInterval(timer);
  }, []);

  // Refresh employee list whenever a chat/group modal opens or the tab regains focus
  useEffect(() => {
    if (isDirectModalOpen || isGroupModalOpen || isGroupInfoOpen) {
      loadEmployees();
    }
  }, [isDirectModalOpen, isGroupModalOpen, isGroupInfoOpen, loadEmployees]);

  useEffect(() => {
    const handleFocus = () => {
      loadEmployees();
      loadRooms({ silent: true });
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [loadEmployees, loadRooms]);

  // Fallback polling when Socket.IO is offline
  useEffect(() => {
    if (realtimeStatus === 'connected') return undefined;
    const timer = setInterval(() => {
      loadRooms({ silent: true });
      if (activeRoomIdRef.current) {
        loadMessages(activeRoomIdRef.current, { silent: true });
      }
    }, 6000);
    return () => clearInterval(timer);
  }, [realtimeStatus, loadMessages, loadRooms]);

  const activeRoom = useMemo(
    () => rooms.find((r) => String(r.id) === String(activeRoomId)) || null,
    [rooms, activeRoomId]
  );

  const filteredRooms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rooms.filter((r) => {
      if (filterTab === 'direct' && r.type !== 'direct') return false;
      if (filterTab === 'group' && r.type !== 'group') return false;
      if (deptFilter) {
        if (r.type === 'group') {
          if ((r.department || '').toLowerCase() !== deptFilter.toLowerCase()) return false;
        } else {
          const partner = getDirectPartner(r, currentUserId);
          if ((partner?.department || '').toLowerCase() !== deptFilter.toLowerCase()) return false;
        }
      }
      if (!q) return true;
      const title = getRoomTitle(r, currentUserId).toLowerCase();
      const dept = (r.department || '').toLowerCase();
      const preview = (r.lastMessagePreview || '').toLowerCase();
      return title.includes(q) || dept.includes(q) || preview.includes(q);
    });
  }, [rooms, filterTab, deptFilter, searchQuery, currentUserId]);

  const activeTypingNames = useMemo(() => {
    if (!activeRoom) return [];
    const map = typingByRoom[String(activeRoom.id)] || {};
    const now = Date.now();
    const activeIds = Object.entries(map)
      .filter(([, exp]) => exp > now)
      .map(([uid]) => uid);
    if (activeIds.length === 0) return [];
    const byId = new Map((activeRoom.participants || []).map((p) => [String(p.userId), p.name]));
    return activeIds.map((uid) => byId.get(uid) || 'Someone');
  }, [activeRoom, typingByRoom]);

  const handleComposerChange = (val) => {
    setComposer(val);
    if (!activeRoomId) return;
    emitChatTyping(activeRoomId, Boolean(val.trim()));
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      emitChatTyping(activeRoomId, false);
    }, 2500);
  };

  const handleSend = async (e) => {
    e?.preventDefault();
    const text = composer.trim();
    if (!text || !activeRoomId || sending) return;

    setSending(true);
    emitChatTyping(activeRoomId, false);
    try {
      const created = await chatService.sendMessage(activeRoomId, {
        body: text,
        replyToId: replyTo?.id || null,
      });
      setComposer('');
      setReplyTo(null);
      setMessages((prev) => [...prev, created]);
      loadRooms({ silent: true });
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMessage = async (msgId) => {
    if (!activeRoomId || !msgId) return;
    try {
      await chatService.deleteMessage(activeRoomId, msgId);
      setMessages((prev) => prev.filter((m) => m.id !== msgId));
      loadRooms({ silent: true });
    } catch {
      // ignore
    }
  };

  const handleRoomOpenedOrCreated = (room) => {
    if (!room?.id) return;
    setRooms((prev) => {
      const exists = prev.some((r) => String(r.id) === String(room.id));
      return exists ? prev.map((r) => (String(r.id) === String(room.id) ? room : r)) : [room, ...prev];
    });
    if (
      (filterTab === 'direct' && room.type !== 'direct') ||
      (filterTab === 'group' && room.type !== 'group')
    ) {
      setFilterTab('all');
    }
    if (deptFilter) setDeptFilter('');
    if (searchQuery) setSearchQuery('');
    setActiveRoomId(String(room.id));
  };

  const totalUnread = useMemo(
    () => rooms.reduce((acc, r) => acc + (Number(r.unreadCount) || 0), 0),
    [rooms]
  );

  const activePartner = activeRoom ? getDirectPartner(activeRoom, currentUserId) : null;
  const activePartnerOnline = activePartner ? onlineIds.has(String(activePartner.userId)) : false;

  return (
    <div className="flex flex-col h-[calc(100vh-8.5rem)] min-h-[520px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
      <div className="flex flex-1 min-h-0">
        {/* Left Sidebar: Conversations */}
        <aside
          className={`w-full md:w-80 lg:w-96 border-r border-slate-200 dark:border-slate-800 flex flex-col bg-slate-50/40 dark:bg-slate-900/60 ${
            activeRoomId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* Sidebar Header */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Live Chat
                </h1>
                {totalUnread > 0 && (
                  <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-blue-600 text-white">
                    {totalUnread}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  title={
                    realtimeStatus === 'connected'
                      ? 'Live connection active'
                      : 'Polling fallback active'
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-medium ${
                    realtimeStatus === 'connected'
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
                  }`}
                >
                  {realtimeStatus === 'connected' ? (
                    <Wifi className="w-3 h-3" />
                  ) : (
                    <WifiOff className="w-3 h-3" />
                  )}
                  {realtimeStatus === 'connected' ? 'Live' : 'Sync'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsDirectModalOpen(true)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Employee Chat
              </button>
              {canManageGroups && (
                <button
                  type="button"
                  onClick={() => setIsGroupModalOpen(true)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                >
                  <Users className="w-3.5 h-3.5" />
                  Dept Group
                </button>
              )}
            </div>

            {/* Search & Department Filter */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search chats or departments..."
                  className="w-full pl-9 pr-3 py-1.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <div className="flex flex-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-medium">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'direct', label: 'Direct' },
                    { id: 'group', label: 'Groups' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterTab(tab.id)}
                      className={`flex-1 py-1 rounded-md transition-colors ${
                        filterTab === tab.id
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {departments.length > 0 && (
                  <select
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                    className="px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 max-w-[125px]"
                    title="Filter by department"
                  >
                    <option value="">All Depts</option>
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          </div>

          {/* Room List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
            {loadingRooms ? (
              <div className="p-8 flex items-center justify-center text-slate-400 gap-2 text-sm">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading chats...
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <div className="w-11 h-11 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  No conversations yet
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Start a direct chat with an employee or create a department group.
                </p>
              </div>
            ) : (
              filteredRooms.map((room) => {
                const isActive = String(room.id) === String(activeRoomId);
                const partner = getDirectPartner(room, currentUserId);
                const title = getRoomTitle(room, currentUserId);
                const isOnline =
                  room.type === 'direct' && partner
                    ? onlineIds.has(String(partner.userId))
                    : false;
                const dept =
                  room.type === 'group' ? room.department : partner?.department;
                const unread = Number(room.unreadCount) || 0;

                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => setActiveRoomId(String(room.id))}
                    className={`w-full flex items-start gap-3 px-4 py-3 text-left transition-colors ${
                      isActive
                        ? 'bg-blue-50/90 dark:bg-blue-500/15 border-l-4 border-l-blue-600'
                        : 'hover:bg-slate-100/70 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div
                      className={`relative w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                        room.type === 'group'
                          ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                          : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                      }`}
                    >
                      {room.type === 'group' ? (
                        <Hash className="w-4 h-4" />
                      ) : (
                        title.slice(0, 2).toUpperCase()
                      )}
                      {isOnline && (
                        <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {title}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {formatTime(room.lastMessageAt)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {room.lastMessagePreview ||
                            (room.type === 'group'
                              ? `${room.participants?.length || 0} members`
                              : 'No messages yet')}
                        </p>
                        {unread > 0 && (
                          <span className="px-1.5 py-0.5 min-w-[20px] text-center text-[10px] font-bold rounded-full bg-blue-600 text-white shrink-0">
                            {unread}
                          </span>
                        )}
                      </div>

                      {dept && (
                        <div className="mt-1">
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            <Building2 className="w-2.5 h-2.5" />
                            {dept}
                          </span>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Pane: Active Conversation */}
        <section
          className={`flex-1 flex flex-col min-w-0 bg-white dark:bg-slate-900 ${
            activeRoomId ? 'flex' : 'hidden md:flex'
          }`}
        >
          {!activeRoom ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4">
                <MessageSquare className="w-8 h-8" />
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                CRM Team Live Chat
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mt-1 mb-5">
                Message any employee directly or create department-based groups to coordinate leads, deals, and tasks in real time.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsDirectModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                >
                  <Plus className="w-4 h-4" />
                  Chat with Employee
                </button>
                {canManageGroups && (
                  <button
                    type="button"
                    onClick={() => setIsGroupModalOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                  >
                    <Users className="w-4 h-4" />
                    Create Department Group
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setActiveRoomId('')}
                    className="md:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <div
                    className={`relative w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                      activeRoom.type === 'group'
                        ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                        : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                    }`}
                  >
                    {activeRoom.type === 'group' ? (
                      <Hash className="w-4 h-4" />
                    ) : (
                      getRoomTitle(activeRoom, currentUserId).slice(0, 2).toUpperCase()
                    )}
                    {activePartnerOnline && (
                      <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {getRoomTitle(activeRoom, currentUserId)}
                      </h2>
                      {(activeRoom.department || activePartner?.department) && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300">
                          <Building2 className="w-3 h-3" />
                          {activeRoom.department || activePartner?.department}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {activeRoom.type === 'group'
                        ? `${activeRoom.participants?.length || 0} members`
                        : activePartnerOnline
                        ? 'Online now'
                        : activePartner?.roleName || activePartner?.email || 'Offline'}
                    </div>
                  </div>
                </div>

                {activeRoom.type === 'group' && (
                  <button
                    type="button"
                    onClick={() => setIsGroupInfoOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
                  >
                    <Info className="w-4 h-4" />
                    Group Info
                  </button>
                )}
              </div>

              {/* Message Feed */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/60 dark:bg-slate-950/40">
                {loadingMessages ? (
                  <div className="flex items-center justify-center py-12 text-slate-400 gap-2 text-sm">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Loading messages...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="text-center py-12 text-xs text-slate-400">
                    No messages yet. Say hello!
                  </div>
                ) : (
                  messages.map((msg, idx) => {
                    const prev = messages[idx - 1];
                    const showDay =
                      !prev ||
                      formatDayLabel(prev.createdAt) !== formatDayLabel(msg.createdAt);
                    const isMine = String(msg.senderId) === currentUserId;

                    if (msg.messageType === 'system') {
                      return (
                        <React.Fragment key={msg.id}>
                          {showDay && (
                            <div className="flex justify-center my-2">
                              <span className="px-3 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {formatDayLabel(msg.createdAt)}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-center my-1">
                            <span className="px-3 py-1 rounded-full text-[11px] bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">
                              {msg.body}
                            </span>
                          </div>
                        </React.Fragment>
                      );
                    }

                    return (
                      <React.Fragment key={msg.id}>
                        {showDay && (
                          <div className="flex justify-center my-2">
                            <span className="px-3 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {formatDayLabel(msg.createdAt)}
                            </span>
                          </div>
                        )}
                        <div
                          className={`group flex items-end gap-2 ${
                            isMine ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          {!isMine && (
                            <div className="w-7 h-7 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center text-[10px] font-bold shrink-0">
                              {(msg.senderName || '?').slice(0, 2).toUpperCase()}
                            </div>
                          )}

                          <div
                            className={`max-w-[78%] sm:max-w-[68%] flex flex-col ${
                              isMine ? 'items-end' : 'items-start'
                            }`}
                          >
                            {!isMine && activeRoom.type === 'group' && (
                              <div className="flex items-center gap-1.5 mb-0.5 px-1">
                                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                  {msg.senderName}
                                </span>
                                {msg.senderDepartment && (
                                  <span className="text-[10px] text-slate-400">
                                    · {msg.senderDepartment}
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="flex items-center gap-1.5">
                              {isMine && (
                                <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={() => setReplyTo(msg)}
                                    title="Reply"
                                    className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                  >
                                    <Reply className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteMessage(msg.id)}
                                    title="Delete"
                                    className="p-1 rounded text-slate-400 hover:text-rose-600"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}

                              <div
                                className={`rounded-2xl px-3.5 py-2 text-sm shadow-2xs whitespace-pre-wrap break-words ${
                                  isMine
                                    ? 'bg-blue-600 text-white rounded-br-xs'
                                    : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700 rounded-bl-xs'
                                }`}
                              >
                                {msg.replyTo && (
                                  <div
                                    className={`mb-1.5 pl-2 border-l-2 text-xs ${
                                      isMine
                                        ? 'border-blue-200 text-blue-100'
                                        : 'border-blue-500 text-slate-500 dark:text-slate-400'
                                    }`}
                                  >
                                    <div className="font-semibold">
                                      {msg.replyTo.senderName}
                                    </div>
                                    <div className="truncate max-w-[240px]">
                                      {msg.replyTo.body}
                                    </div>
                                  </div>
                                )}
                                <div>{msg.body}</div>
                                <div
                                  className={`text-[10px] mt-1 text-right ${
                                    isMine
                                      ? 'text-blue-100/80'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {formatTime(msg.createdAt)}
                                </div>
                              </div>

                              {!isMine && (
                                <button
                                  type="button"
                                  onClick={() => setReplyTo(msg)}
                                  title="Reply"
                                  className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                >
                                  <Reply className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}

                {activeTypingNames.length > 0 && (
                  <div className="text-xs italic text-slate-500 dark:text-slate-400 px-2">
                    {activeTypingNames.join(', ')}{' '}
                    {activeTypingNames.length === 1 ? 'is' : 'are'} typing...
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* Composer */}
              <form
                onSubmit={handleSend}
                className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2"
              >
                {replyTo && (
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-blue-600 dark:text-blue-400">
                        Replying to {replyTo.senderName}:{' '}
                      </span>
                      <span className="text-slate-600 dark:text-slate-300 truncate">
                        {replyTo.body}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyTo(null)}
                      className="p-0.5 text-slate-400 hover:text-slate-600"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                <div className="flex items-end gap-2">
                  <textarea
                    rows={1}
                    value={composer}
                    onChange={(e) => handleComposerChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder={`Message ${getRoomTitle(activeRoom, currentUserId)}...`}
                    className="flex-1 resize-none max-h-32 px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={!composer.trim() || sending}
                    className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 transition-colors shrink-0"
                    title="Send message"
                  >
                    {sending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      {canManageGroups && (
        <CreateGroupModal
          isOpen={isGroupModalOpen}
          onClose={() => setIsGroupModalOpen(false)}
          employees={employees}
          departments={departments}
          currentUserId={currentUserId}
          onlineIds={onlineIds}
          onCreated={handleRoomOpenedOrCreated}
        />
      )}

      <NewDirectChatModal
        isOpen={isDirectModalOpen}
        onClose={() => setIsDirectModalOpen(false)}
        employees={employees}
        departments={departments}
        currentUserId={currentUserId}
        onlineIds={onlineIds}
        onOpened={handleRoomOpenedOrCreated}
      />

      <GroupInfoModal
        isOpen={isGroupInfoOpen}
        onClose={() => setIsGroupInfoOpen(false)}
        room={activeRoom}
        employees={employees}
        departments={departments}
        currentUserId={currentUserId}
        canManageGroups={canManageGroups}
        onlineIds={onlineIds}
        onUpdated={(updated) => {
          setRooms((prev) =>
            prev.map((r) => (String(r.id) === String(updated.id) ? updated : r))
          );
          if (String(updated.id) === String(activeRoomIdRef.current)) {
            loadMessages(updated.id, { silent: true });
          }
        }}
        onLeft={(leftId) => {
          setRooms((prev) => prev.filter((r) => String(r.id) !== String(leftId)));
          setActiveRoomId('');
        }}
      />
    </div>
  );
}
