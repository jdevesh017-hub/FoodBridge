import { useEffect, useState } from 'react';
import L from 'leaflet';
import { point, type DeviceFix } from '../../utils/deviceLocation';
import { accuracyCircle, mapButton, pin, useCartoMap } from './useCartoMap';

export interface LocationPickerMapProps {
  initialLat?: number;
  initialLng?: number;
  onConfirm: (lat: number, lng: number) => void;
  onCancel: () => void;
  saving?: boolean;
}

export function LocationPickerMap({ initialLat, initialLng, onConfirm, onCancel, saving }: LocationPickerMapProps) {
  const { map, canvas, locateMe, locating, message } = useCartoMap();
  const [selected, setSelected] = useState(() => point(initialLat, initialLng));
  const [gps, setGps] = useState<DeviceFix>();
  const busy = locating || saving;

  useEffect(() => {
    if (!map) return;
    const initial = point(initialLat, initialLng);
    if (initial) map.setView(initial, 16);
    else map.fitWorld();
  }, [initialLat, initialLng, map]);

  useEffect(() => {
    if (!map) return;
    const layers = L.layerGroup().addTo(map);
    const choose = (position: L.LatLng) => {
      if (busy) return;
      const { lat, lng } = position.wrap();
      const next = point(+lat.toFixed(6), +lng.toFixed(6));
      if (next) {
        setGps(undefined);
        setSelected(next);
        // Wrapping even an in-range longitude can change its last decimal.
        // Pan only when the user picked a different copy of the world.
        if (Math.abs(position.lng) > 180) map.panTo(next, { animate: false });
      }
    };
    // A double-click zoom starts with a click. Keep it from moving the pin.
    let pending: number | undefined;
    const cancel = () => window.clearTimeout(pending);
    const click = (event: L.LeafletMouseEvent) => {
      cancel();
      pending = window.setTimeout(() => choose(event.latlng), 250);
    };
    map.on('click', click);
    map.on('dblclick zoomstart dragstart', cancel);
    if (gps) accuracyCircle(gps).addTo(layers);
    if (selected) {
      const marker = L.marker(selected, { icon: pin('•'), title: 'Selected location', draggable: !busy }).addTo(layers);
      marker.on('dragend', () => choose(marker.getLatLng()));
    }
    return () => {
      cancel();
      map.off('click', click);
      map.off('dblclick zoomstart dragstart', cancel);
      layers.remove();
    };
  }, [selected, gps, busy, map]);

  return (
    <div className="bg-[#F7F6F0] border border-[#E2DFD2] rounded-xl p-3 space-y-3 text-xs text-[#183D2B]">
      <p>Tap the map or drag the pin to adjust it. Confirm to use this location.</p>
      <div className="rounded-lg overflow-hidden h-[260px] sm:h-[300px]">{canvas('Interactive location picker map')}</div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={mapButton} disabled={busy} onClick={() => locateMe(fix => {
          setGps(fix);
          setSelected([+fix.lat.toFixed(6), +fix.lng.toFixed(6)]);
        })}>{locating ? 'Locating…' : 'My location'}</button>
        <button type="button" className={mapButton} disabled={!selected || busy}
          onClick={() => selected && map?.setView(selected, 16, { animate: false })}>Recenter</button>
      </div>
      <p role="status">{selected ? selected.join(', ') : 'No pin selected.'} {gps && <>GPS ±{Math.ceil(gps.accuracy)} m</>}</p>
      {message && <p role="alert">{message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={mapButton} disabled={saving} onClick={onCancel}>Cancel</button>
        <button type="button" className="min-h-10 rounded-lg bg-[#183D2B] text-white px-3 font-semibold cursor-pointer disabled:opacity-60"
          disabled={!selected || busy} onClick={() => selected && onConfirm(...selected)}>
          {saving ? 'Saving…' : 'Confirm Location'}
        </button>
      </div>
    </div>
  );
}

export default LocationPickerMap;
