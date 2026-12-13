import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin } from 'lucide-react';

export interface LocationPickerMapProps {
  initialLat?: number;
  initialLng?: number;
  onConfirm: (lat: number, lng: number) => void;
  onCancel: () => void;
}

let hasWarnedMissingCartoKey = false;

/**
 * LocationPickerMap
 * Lazy-loaded interactive Leaflet pin picker for registration.
 * - Never invents coordinates or hardcodes a city: starts at neutral world view [20, 0]
 *   unless coordinates are already provided.
 * - Requires explicit user click/drag and confirmation before saving coordinates.
 */
export const LocationPickerMap: React.FC<LocationPickerMapProps> = ({
  initialLat,
  initialLng,
  onConfirm,
  onCancel,
}) => {
  const hasInitial =
    typeof initialLat === 'number' &&
    !isNaN(initialLat) &&
    typeof initialLng === 'number' &&
    !isNaN(initialLng);

  const [pickedCoords, setPickedCoords] = useState<{ lat: number; lng: number } | null>(
    hasInitial ? { lat: initialLat, lng: initialLng } : null
  );

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [tileError, setTileError] = useState(false);

  const cartoApiKey = import.meta.env.VITE_CARTO_API_KEY;

  const createPinIcon = () =>
    L.divIcon({
      className: 'custom-leaflet-marker',
      html: `<div style="display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.3));cursor:grab;">
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="16" cy="16" r="13" fill="#183D2B" stroke="#FFFFFF" stroke-width="2.5" />
          <circle cx="16" cy="16" r="5" fill="#C77A54" />
        </svg>
      </div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });

  useEffect(() => {
    if (!mapContainerRef.current) return;
    let isDisposed = false;

    if (!mapInstanceRef.current) {
      const center: [number, number] = hasInitial ? [initialLat!, initialLng!] : [20, 0];
      const zoom = hasInitial ? 14 : 2;

      const map = L.map(mapContainerRef.current, {
        center,
        zoom,
        zoomControl: true,
        scrollWheelZoom: true,
        zoomAnimation: false,
        fadeAnimation: false,
      });

      // CartoDB Voyager tiles (consistent with LeafletMap)
      if (cartoApiKey) {
        const tileLayer = L.tileLayer(
          `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cartoApiKey)}`,
          {
            attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
            maxZoom: 19,
          }
        );
        tileLayer.on('tileerror', () => {
          if (!isDisposed) setTileError(true);
        });
        tileLayer.addTo(map);
      } else if (!hasWarnedMissingCartoKey) {
        console.warn('Map tiles need a CARTO API key — see README');
        hasWarnedMissingCartoKey = true;
      }

      const placeOrMoveMarker = (lat: number, lng: number) => {
        const roundedLat = Math.round(lat * 10000) / 10000;
        const roundedLng = Math.round(lng * 10000) / 10000;
        setPickedCoords({ lat: roundedLat, lng: roundedLng });

        if (markerRef.current) {
          markerRef.current.setLatLng([roundedLat, roundedLng]);
        } else {
          const marker = L.marker([roundedLat, roundedLng], {
            icon: createPinIcon(),
            draggable: true,
          }).addTo(map);

          marker.on('dragend', () => {
            const pos = marker.getLatLng();
            const nextLat = Math.round(pos.lat * 10000) / 10000;
            const nextLng = Math.round(pos.lng * 10000) / 10000;
            setPickedCoords({ lat: nextLat, lng: nextLng });
          });

          markerRef.current = marker;
        }
      };

      if (hasInitial) {
        placeOrMoveMarker(initialLat!, initialLng!);
      }

      map.on('click', (e: L.LeafletMouseEvent) => {
        placeOrMoveMarker(e.latlng.lat, e.latlng.lng);
      });

      mapInstanceRef.current = map;
    }

    const resizeObserver = new ResizeObserver(() => {
      if (!isDisposed && mapInstanceRef.current) {
        try {
          mapInstanceRef.current.invalidateSize(false);
        } catch {
          // Ignore resize events during teardown
        }
      }
    });
    resizeObserver.observe(mapContainerRef.current);

    return () => {
      isDisposed = true;
      resizeObserver.disconnect();
      if (mapInstanceRef.current) {
        try {
          mapInstanceRef.current.stop();
          mapInstanceRef.current.off();
          mapInstanceRef.current.remove();
        } catch {
          // Ignore teardown errors
        }
        mapInstanceRef.current = null;
        markerRef.current = null;
      }
    };
  }, [cartoApiKey]);

  return (
    <div className="bg-[#F7F6F0] border border-[#E2DFD2] rounded-xl p-3.5 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[#183D2B] flex items-center gap-1.5">
          <MapPin className="w-4 h-4 text-[#C77A54]" aria-hidden="true" />
          <span>
            {pickedCoords
              ? 'Drag the pin or click the map to adjust your location.'
              : 'Click anywhere on the map to place your location pin.'}
          </span>
        </span>
      </div>

      <div className="relative w-full h-[260px] sm:h-[300px] bg-[#E8EDE2] rounded-lg overflow-hidden border border-[#E2DFD2]">
        <div
          ref={mapContainerRef}
          className="w-full h-full"
          aria-label="Interactive location picker map"
        />
        {(!cartoApiKey || tileError) && (
          <div
            role="status"
            className="absolute top-3 left-3 right-3 z-[1000] bg-white/95 backdrop-blur-xs px-3 py-1.5 rounded text-xs border border-[#E2DFD2] flex items-center gap-2 text-[#252923]"
          >
            <span className="w-2 h-2 rounded-full bg-[#C77A54] shrink-0" aria-hidden="true" />
            <span>
              {!cartoApiKey
                ? 'Map tiles need a CARTO API key — see README'
                : 'Map tiles could not load — you can still click to pick coordinates or enter them manually.'}
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-1">
        <span className="text-xs text-[#50544C]">
          {pickedCoords ? 'Pin placed and ready to confirm.' : 'No location pin placed yet.'}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 sm:flex-initial min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/50 rounded-lg cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!pickedCoords}
            onClick={() => {
              if (pickedCoords) {
                onConfirm(pickedCoords.lat, pickedCoords.lng);
              }
            }}
            className="flex-1 sm:flex-initial min-h-[40px] px-4 py-2 text-xs font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer"
          >
            Confirm Location
          </button>
        </div>
      </div>
    </div>
  );
};

export default LocationPickerMap;
