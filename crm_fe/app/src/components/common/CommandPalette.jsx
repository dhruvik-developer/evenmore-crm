import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { backdropVariants, modalVariants } from '../ui/motionPresets';
import { useERP } from '../../context/ERPContext';
import { useAppStore } from '../../stores/appStore';
import { canOpenPath, canUseDashboard } from '../../utils/navAccess';
import { Search, ShoppingCart, Truck, ReceiptIndianRupee as Receipt, Package, Users, Building2, FileSpreadsheet, ArrowRight, BarChart3, X, Layers, Sparkles, UserPlus, CheckSquare, Loader2, } from 'lucide-react';
import { globalSearch } from '../../services/platformService';
import { formatTenantAmount } from '../../utils/currencyUtils';
/** What the palette searches while it is closed: nothing. */
const NO_RECORDS = { items: [] };
/**
 * Record types the server searches (`/search/`, upgrade §12): customers,
 * leads and CRM tasks. The server scopes them to the tenant, the caller's
 * permissions and CRM access, and returns the route that opens each exact record.
 */
const SERVER_RESULT_STYLE = {
    customer: { icon: Users, category: 'Customers' },
    vendor: { icon: Building2, category: 'Suppliers & Vendors' },
    lead: { icon: UserPlus, category: 'Leads' },
    task: { icon: CheckSquare, category: 'Tasks' },
};
export const CommandPalette = ({ isOpen, onClose }) => (
    <AnimatePresence>
      {isOpen && <CommandPaletteInner isOpen={isOpen} onClose={onClose} />}
    </AnimatePresence>
);

const CommandPaletteInner = ({ isOpen, onClose }) => {
    const navigate = useNavigate();
    const currentUser = useAppStore((s) => s.currentUser);
    const grantedPermissions = useAppStore((s) => s.permissions);
    const planFeatures = useAppStore((s) => s.planFeatures);
    // The palette is mounted on every screen but searches only once it is open,
    // and reading a collection is what loads it — so the collections it
    // searches locally are pulled on the first Ctrl+K, not on every page.
    // Parties, purchase documents, leads and tasks come from `/search/`.
    const erp = useERP();
    const { items } = isOpen ? erp : NO_RECORDS;
    const globalSearchText = useAppStore((s) => s.globalSearch);
    const setGlobalSearchText = useAppStore((s) => s.setGlobalSearch);
    const [query, setQuery] = useState(() => globalSearchText || '');
    const [serverResults, setServerResults] = useState([]);
    const [serverLoading, setServerLoading] = useState(false);

    useEffect(() => {
        if (isOpen && globalSearchText) {
            setQuery(globalSearchText);
        }
    }, [isOpen, globalSearchText]);

    const handleClose = () => {
        setGlobalSearchText?.('');
        onClose?.();
    };
    // Server search, debounced; a newer query aborts the one in flight.
    useEffect(() => {
        const q = query.trim();
        if (!isOpen || q.length < 2) {
            setServerResults([]);
            setServerLoading(false);
            return undefined;
        }
        const controller = new AbortController();
        setServerLoading(true);
        const timer = setTimeout(() => {
            globalSearch(q, { signal: controller.signal })
                .then((rows) => {
                    if (controller.signal.aborted) return;
                    setServerResults(rows.map((row) => {
                        const style = SERVER_RESULT_STYLE[row.type] || { icon: Layers, category: 'Records' };
                        return { label: row.label, sub: row.sublabel || '', path: row.url, icon: style.icon, category: style.category };
                    }));
                })
                .catch(() => { if (!controller.signal.aborted) setServerResults([]); })
                .finally(() => { if (!controller.signal.aborted) setServerLoading(false); });
        }, 250);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [query, isOpen]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef(null);
    useEffect(() => {
        if (isOpen) {
            setTimeout(() => inputRef.current?.focus(), 50);
            setQuery('');
            setSelectedIndex(0);
        }
    }, [isOpen]);
    // Global keydown for Escape
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);
    const cleanQuery = query.trim().toLowerCase();
    // Search results grouping
    const navigationItems = [
        { label: 'CRM Dashboard', path: '/crm/dashboard', icon: BarChart3, category: 'Navigation' },
        { label: 'CRM Reports', path: '/crm/reports', icon: BarChart3, category: 'Navigation' },
        { label: 'CRM Leads', path: '/crm/leads', icon: Users, category: 'Navigation' },
        { label: 'CRM Tasks', path: '/crm/tasks', icon: CheckSquare, category: 'Navigation' },
        { label: 'Deals', path: '/crm/deals', icon: Layers, category: 'Navigation' },
        { label: 'Contracts', path: '/crm/contracts', icon: FileSpreadsheet, category: 'Navigation' },
        { label: 'User Tracking', path: '/crm/user-allocation', icon: Users, category: 'Navigation' },
        { label: 'Lead Stage Tasks & Setup', path: '/crm/leads/stage-tasks', icon: Layers, category: 'Navigation' },
        { label: 'Parties Directory', path: '/parties', icon: Building2, category: 'Navigation' },
        { label: 'Product Inventory', path: '/products', icon: Package, category: 'Navigation' },
        { label: 'Administration Users', path: '/administration/users', icon: Users, category: 'Navigation' },
        { label: 'Administration Roles', path: '/administration/roles', icon: Users, category: 'Navigation' },
        { label: 'System Settings', path: '/administration/settings', icon: Layers, category: 'Navigation' },
    ].filter((n) => {
        return canOpenPath(n.path, grantedPermissions, currentUser, planFeatures);
    }).filter((n) => !cleanQuery || String(n.label ?? '').toLowerCase().includes(cleanQuery));
    const matchedItems = items
        .filter((i) => String(i.name ?? '').toLowerCase().includes(cleanQuery) ||
        String(i.sku ?? '').toLowerCase().includes(cleanQuery) ||
        (i.category && String(i.category ?? '').toLowerCase().includes(cleanQuery)))
        .slice(0, 4)
        .map((i) => ({
        label: `[${i.sku}] ${i.name}`,
        sub: `Stock: ${i.stock || 0} ${i.unit || 'pcs'} • Selling: ${formatTenantAmount(i.sellingPrice)}`,
        path: '/products',
        icon: Package,
        category: 'Product Inventory',
    }));
    const allResults = [
        ...(cleanQuery ? matchedItems : []),
        ...(cleanQuery ? serverResults : []),
        ...navigationItems,
    ].filter((r) => !r.path || canOpenPath(r.path, grantedPermissions || [], currentUser, planFeatures));
    const handleSelect = (result) => {
        navigate(result.path);
        onClose();
    };
    const handleKeyDownList = (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex((prev) => (prev + 1) % Math.max(1, allResults.length));
        }
        else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex((prev) => (prev - 1 + allResults.length) % Math.max(1, allResults.length));
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            if (allResults[selectedIndex]) {
                handleSelect(allResults[selectedIndex]);
            }
        }
    };
    return (<motion.div
      key="command-palette-backdrop"
      variants={backdropVariants}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-start justify-center p-2 pt-12 sm:p-4 sm:pt-20"
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Global Search"
        variants={modalVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[75vh]"
      >
        {/* Search Bar Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 bg-slate-50/50">
          <Search className="w-5 h-5 text-blue-600 shrink-0"/>
          <input ref={inputRef} type="text" value={query} onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
        }} onKeyDown={handleKeyDownList} placeholder="Search product, customer, lead, task, or page..." className="w-full bg-transparent text-sm font-medium text-slate-800 placeholder-slate-400 focus:outline-none"/>
          <div className="flex items-center gap-1.5">
            <kbd className="px-2 py-0.5 text-[11px] font-mono font-semibold text-slate-500 bg-slate-200/80 rounded border border-slate-300">
              ESC
            </kbd>
            <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer">
              <X size={16}/>
            </button>
          </div>
        </div>

        {/* Results List */}
        <div className="overflow-y-auto p-2 space-y-1 divide-y divide-slate-100 flex-1 text-xs">
          {allResults.length === 0 ? (<div className="py-12 text-center text-slate-400 space-y-2">
              <Sparkles className="w-8 h-8 mx-auto text-slate-300"/>
              <p className="font-semibold text-slate-600">{serverLoading ? 'Searching records…' : 'No matching records found'}</p>
              <p className="text-[11px] text-slate-400">Try searching for an SKU, customer name, document number, or page name.</p>
            </div>) : (allResults.map((res, index) => {
            const Icon = res.icon || Layers;
            const isSelected = index === selectedIndex;
            return (<div key={`${res.category}-${res.label}-${index}`} onClick={() => handleSelect(res)} onMouseEnter={() => setSelectedIndex(index)} className={`flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-colors ${isSelected ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-800'}`}>
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`p-2 rounded-lg shrink-0 ${isSelected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
                      <Icon size={16}/>
                    </div>
                    <div className="truncate">
                      <p className="font-semibold truncate">{res.label}</p>
                      {res.sub && (<p className={`text-[11px] truncate ${isSelected ? 'text-blue-700' : 'text-slate-500'}`}>
                          {res.sub}
                        </p>)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-3">
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500">
                      {res.category}
                    </span>
                    <ArrowRight size={14} className={`transition-transform ${isSelected ? 'text-blue-600 translate-x-0.5' : 'text-slate-300'}`}/>
                  </div>
                </div>);
        }))}
        </div>

        {/* Footer shortcuts */}
        <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-0 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-white border border-slate-200 rounded mr-1">↑</kbd>
              <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-white border border-slate-200 rounded mr-1">↓</kbd>
              Navigate
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-white border border-slate-200 rounded mr-1">↵</kbd>
              Open
            </span>
          </div>
          <span className="font-semibold text-blue-600 flex items-center gap-1.5">
            {serverLoading && <Loader2 size={12} className="animate-spin" aria-label="Searching records"/>}
            Global Search
          </span>
        </div>
      </motion.div>
    </motion.div>);
};
