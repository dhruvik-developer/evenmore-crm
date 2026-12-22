import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Plus, Minus, Crosshair, Layers, Maximize2, Minimize2 } from 'lucide-react';

const DEFAULT_CENTER = [20.5937, 78.9629];
const DEFAULT_ZOOM = 4;

const LOCATIONIQ_KEY = import.meta.env.VITE_LOCATIONIQ_KEY?.trim() || '';

const OSM_FALLBACK_LAYER = {
  url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
  isLocationIQ: false,
};

function getTileLayerConfig(mapType, isDark, forceOsmFallback = false) {
  if (mapType === 'sat') {
    return {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Tiles &copy; Esri',
      maxZoom: 18,
      isLocationIQ: false,
    };
  }

  if (LOCATIONIQ_KEY && !forceOsmFallback) {
    const style = isDark ? 'dark' : 'streets';
    return {
      url: `https://{s}.locationiq.com/v3/${style}/r/{z}/{x}/{y}.png?key=${encodeURIComponent(LOCATIONIQ_KEY)}`,
      attribution: '&copy; LocationIQ &copy; OpenStreetMap contributors',
      maxZoom: 19,
      subdomains: ['a', 'b', 'c'],
      isLocationIQ: true,
    };
  }

  return OSM_FALLBACK_LAYER;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function initials(name) {
  return String(name || '')
    .split(' ')
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function createStaffIcon(staff, isSelected) {
  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const pillClass = isSelected
    ? 'background:#0f172a;color:#ffffff;border-color:#0f172a;'
    : isDark
      ? 'background:#1e293b;color:#f1f5f9;border-color:#334155;'
      : 'background:#ffffff;color:#334155;border-color:#e2e8f0;';
  const pointerColor = staff.status === 'Online' ? '#10b981' : '#94a3b8';
  const safeColor = escapeHtml(staff.color || '#3b82f6');
  const safeInitials = escapeHtml(initials(staff.name));
  const safeShort = escapeHtml(staff.short || staff.name);
  const safeLastSeen = escapeHtml(staff.lastSeen || '—');

  const html = `
    <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);cursor:pointer;">
      <span style="display:inline-flex;align-items:center;gap:6px;padding:2px 8px 2px 4px;border-radius:9999px;border:1px solid;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,0.18);${pillClass}">
        <span style="width:20px;height:20px;border-radius:9999px;display:grid;place-items:center;font-size:10px;font-weight:700;color:#fff;background:${safeColor};">${safeInitials}</span>
        ${safeShort}
      </span>
      <span style="font-size:10px;font-family:monospace;color:${isDark ? '#94a3b8' : '#475569'};background:rgba(${isDark ? '30, 41, 59' : '255, 255, 255'},${isDark ? 0.9 : 0.88});border-radius:4px;padding:0 4px;margin-top:2px;">${safeLastSeen}</span>
      <span style="width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:10px solid ${pointerColor};"></span>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'crm-staff-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export default function EmployeeLocationMap({
  staff = [],
  selectedId = '',
  mapType = 'map',
  focusRequest = null,
  fitKey = '',
  onSelectStaff,
}) {
  const wrapperRef = useRef(null);
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const tileLayerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const hasFittedRef = useRef(false);
  const onSelectRef = useRef(onSelectStaff);
  onSelectRef.current = onSelectStaff;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDark, setIsDark] = useState(
    () => document.documentElement.getAttribute('data-theme') !== 'light'
  );
  const [useOsmFallback, setUseOsmFallback] = useState(false);

  // Watch document theme changes so LocationIQ tiles (dark/streets) stay in sync
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.getAttribute('data-theme') !== 'light');
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const map = L.map(containerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
      attributionControl: true,
    });

    const markersLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markersLayer;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
      hasFittedRef.current = false;
    };
  }, []);

  // Switch tile layer when mapType, theme, or fallback state changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const cfg = getTileLayerConfig(mapType, isDark, useOsmFallback);
    const layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      ...(cfg.subdomains ? { subdomains: cfg.subdomains } : {}),
    });

    if (cfg.isLocationIQ) {
      layer.once('tileerror', () => {
        setUseOsmFallback(true);
      });
    }

    layer.addTo(map);
    tileLayerRef.current = layer;

    return () => {
      layer.off('tileerror');
    };
  }, [mapType, isDark, useOsmFallback]);

  // Reset auto-fit when date or filter key changes
  useEffect(() => {
    hasFittedRef.current = false;
  }, [fitKey]);

  // Render staff markers
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const coords = [];

    for (const s of staff) {
      if (s.lat == null || s.lng == null) continue;
      const latLng = [s.lat, s.lng];
      coords.push(latLng);

      const marker = L.marker(latLng, {
        icon: createStaffIcon(s, s.id === selectedId),
        zIndexOffset: s.id === selectedId ? 1000 : 0,
      });

      marker.on('click', () => {
        onSelectRef.current?.(s);
      });

      marker.addTo(layer);
    }

    if (coords.length > 0 && !hasFittedRef.current) {
      hasFittedRef.current = true;
      if (coords.length === 1) {
        map.setView(coords[0], 15);
      } else {
        map.fitBounds(L.latLngBounds(coords), { padding: [50, 50], maxZoom: 15 });
      }
    }
  }, [staff, selectedId]);

  // Fly to focused user when triggered
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest?.id) return;
    const target = staff.find((s) => s.id === focusRequest.id);
    if (!target || target.lat == null || target.lng == null) return;
    map.flyTo([target.lat, target.lng], 16, { duration: 0.6 });
  }, [focusRequest, staff]);

  // Sync native fullscreen state and resize Leaflet tiles
  useEffect(() => {
    function handleFsChange() {
      const active = document.fullscreenElement === wrapperRef.current;
      setIsFullscreen(active);
      setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }
    function handleKeyDown(e) {
      if (e.key === 'Escape' && isFullscreen && !document.fullscreenElement) {
        setIsFullscreen(false);
        setTimeout(() => mapRef.current?.invalidateSize(), 100);
      }
    }
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreen]);

  async function toggleFullscreen() {
    const el = wrapperRef.current;
    if (!el) return;

    if (!isFullscreen) {
      if (el.requestFullscreen) {
        try {
          await el.requestFullscreen();
          return;
        } catch {
          // Fall back to CSS fullscreen if Fullscreen API is blocked.
        }
      }
      setIsFullscreen(true);
      setTimeout(() => mapRef.current?.invalidateSize(), 100);
    } else {
      if (document.fullscreenElement && document.exitFullscreen) {
        try {
          await document.exitFullscreen();
          return;
        } catch {
          // Fall through to CSS exit.
        }
      }
      setIsFullscreen(false);
      setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }
  }

  function handleResetView() {
    const map = mapRef.current;
    if (!map) return;
    const coords = staff
      .filter((s) => s.lat != null && s.lng != null)
      .map((s) => [s.lat, s.lng]);

    if (coords.length === 0) {
      map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    } else if (coords.length === 1) {
      map.flyTo(coords[0], 15, { duration: 0.5 });
    } else {
      map.fitBounds(L.latLngBounds(coords), { padding: [50, 50], maxZoom: 15 });
    }
  }

  return (
    <div
      ref={wrapperRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 w-screen h-screen bg-slate-100 overflow-hidden'
          : 'relative z-0 overflow-hidden bg-slate-100'
      }
      style={isFullscreen ? undefined : { height: 380 }}
    >
      <div ref={containerRef} className="w-full h-full z-0" />

      <div className="absolute left-3 top-3 z-[400] flex flex-col gap-1">
        <button
          type="button"
          onClick={() => mapRef.current?.zoomIn()}
          className="w-8 h-8 grid place-items-center bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600 hover:bg-slate-50 cursor-pointer"
          aria-label="Zoom in"
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          onClick={() => mapRef.current?.zoomOut()}
          className="w-8 h-8 grid place-items-center bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600 hover:bg-slate-50 cursor-pointer"
          aria-label="Zoom out"
        >
          <Minus size={15} />
        </button>
      </div>

      <button
        type="button"
        onClick={toggleFullscreen}
        className="absolute right-3 top-3 z-[400] inline-flex items-center gap-1.5 px-2.5 h-8 bg-white border border-slate-200 rounded-lg shadow-sm text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
        aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
        title={isFullscreen ? 'Exit full screen (Esc)' : 'View map in full screen'}
      >
        {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        <span>{isFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
      </button>

      <button
        type="button"
        onClick={handleResetView}
        className="absolute left-3 bottom-3 z-[400] w-8 h-8 grid place-items-center bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600 hover:bg-slate-50 cursor-pointer"
        aria-label="Fit all markers"
        title="Fit all markers"
      >
        <Crosshair size={15} />
      </button>

      {staff.length === 0 && (
        <div className="absolute inset-0 z-[400] grid place-items-center pointer-events-none">
          <span className="text-[11px] font-semibold text-slate-600 bg-white/90 rounded-lg px-3 py-1.5 border border-slate-200 shadow-xs">
            No live location data yet
          </span>
        </div>
      )}

      <span className="absolute right-3 bottom-6 z-[400] inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 bg-white/90 rounded-md px-2 py-1 border border-slate-200 shadow-xs">
        <Layers size={11} /> {staff.length} markers
      </span>
    </div>
  );
}
