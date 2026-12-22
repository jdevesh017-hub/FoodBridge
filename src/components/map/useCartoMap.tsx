import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { locate, type DeviceFix } from '../../utils/deviceLocation';

export const mapButton = 'min-h-10 px-3 py-2 rounded-lg border border-[#E2DFD2] bg-white text-xs font-semibold text-[#183D2B] hover:bg-[#E8EDE2] disabled:opacity-60 cursor-pointer';

export function pin(label: 'P' | 'N' | 'V' | '•') {
  const color = { P: '#183D2B', N: '#994A2C', V: '#526633', '•': '#183D2B' }[label];
  return L.divIcon({
    className: 'foodbridge-pin',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    html: `<span style="display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:${color};border:3px solid white;box-shadow:0 1px 4px #0006;color:white;font:bold 16px system-ui">${label}</span>`,
  });
}

export function accuracyCircle(fix: DeviceFix) {
  return L.circle([fix.lat, fix.lng], {
    radius: fix.accuracy, interactive: false, color: '#183D2B', weight: 1, fillOpacity: 0.12,
  });
}

const maxZoom = 19;

function initializeMap(element: HTMLDivElement) {
  return L.map(element, {
    // A world tile is only 256px tall at level zero. Keep the viewport
    // inside the Web Mercator latitude range even when zoomed all the way out.
    minZoom: 1, maxZoom, maxBounds: [[-85.051129, -180], [85.051129, 180]],
    dragging: true, scrollWheelZoom: true, doubleClickZoom: true,
    touchZoom: true, keyboard: true, zoomControl: true,
    zoomAnimation: false, fadeAnimation: false, trackResize: false,
  });
}

export function useCartoMap() {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map>();
  const [tiles, setTiles] = useState('Loading map…');
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef(0);
  const adjusted = useRef(false);
  const tileLayer = useRef<L.TileLayer | null>(null);

  useEffect(() => {
    const element = container.current!;
    let map: L.Map | undefined;
    let frame = 0;
    const retry = () => tileLayer.current?.redraw();

    function initialize() {
      const instance = initializeMap(element);
      const manual = () => { adjusted.current = true; };
      instance.on('dragstart zoomstart boxzoomstart', manual);
      instance.on('keydown', event => {
        if (event.originalEvent.key.startsWith('Arrow')) manual();
      });

      const key = import.meta.env.VITE_CARTO_API_KEY?.trim();
      if (key) {
        const layer = L.tileLayer(
          `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(key)}`,
          {
            // Voyager serves these tiles through 18. Scale that level for
            // the final zoom step instead of requesting unavailable tiles.
            maxZoom, maxNativeZoom: 18, updateWhenIdle: false,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
          }
        );
        tileLayer.current = layer;
        const failed = new Set<HTMLElement>();
        layer.on('loading', () => setTiles('Loading map…'));
        layer.on('tileerror', event => { failed.add(event.tile); });
        layer.on('tileunload', event => { failed.delete(event.tile); });
        layer.on('load', () => setTiles(failed.size ? 'Map tiles unavailable.' : ''));
        layer.addTo(instance);
      } else {
        setTiles('Map background unavailable. CARTO key missing.');
      }
      setMap(instance);
      return instance;
    }

    // Hidden list tabs have no usable bounds. Keep the last valid size while
    // hidden and measure after layout, including modal and flexbox changes.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!element.clientWidth || !element.clientHeight) return;
        if (!map) map = initialize();
        else map.invalidateSize({ animate: false, pan: true });
      });
    });
    observer.observe(element);
    window.addEventListener('online', retry);
    return () => {
      request.current++;
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('online', retry);
      tileLayer.current?.off();
      tileLayer.current = null;
      if (map) {
        map.stop();
        map.remove();
      }
    };
  }, []);

  const locateMe = async (onFix: (fix: DeviceFix) => void) => {
    const id = ++request.current;
    setLocating(true);
    setMessage('');
    try {
      const fix = await locate();
      if (id !== request.current) return;
      adjusted.current = true;
      map?.setView([fix.lat, fix.lng], 16, { animate: false });
      onFix(fix);
    } catch (error) {
      if (id === request.current) setMessage((error as Error).message);
    } finally {
      if (id === request.current) setLocating(false);
    }
  };

  const canvas = (label: string) => (
    <div className="relative isolate h-full w-full bg-[#E8EDE2] overflow-hidden">
      <div ref={container} role="region" aria-label={label} tabIndex={0}
        className="h-full w-full touch-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#183D2B]" />
      {tiles && (
        <span role="status" className="absolute top-2 left-14 right-2 z-[1000] w-fit max-w-[70%] bg-white/95 rounded p-2 text-xs text-[#183D2B] pointer-events-none">
          {tiles}
          {tiles === 'Map tiles unavailable.' && (
            <button type="button" className="pointer-events-auto ml-2 underline cursor-pointer"
              onClick={() => tileLayer.current?.redraw()}>Retry</button>
          )}
        </span>
      )}
    </div>
  );
  return { map, adjusted, canvas, locateMe, locating, message };
}
