import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { useCartoMap, accuracyCircle, mapButton } from './useCartoMap';
import { type DeviceFix, point } from '../../utils/deviceLocation';
import { FoodDonation } from '../../types';
import { escapeHtml } from '../../utils/escapeHtml';

interface LeafletMapProps {
  donations: FoodDonation[];
  selectedDonationId?: string;
  onSelectDonation?: (donationId: string) => void;
  centerLat?: number;
  centerLng?: number;
  zoom?: number;
}

export const LeafletMap: React.FC<LeafletMapProps> = ({
  donations,
  selectedDonationId,
  onSelectDonation,
  centerLat,
  centerLng,
  zoom = 13,
}) => {
  const { map, adjusted, canvas, locateMe, locating, message } = useCartoMap();
  const [device, setDevice] = useState<DeviceFix>();
  const pins = useRef(new Map<string, L.Marker>());
  const previousSelection = useRef<string | undefined>(undefined);
  const select = useRef(onSelectDonation);
  select.current = onSelectDonation;

  const recenter = React.useCallback(() => {
    if (!map) return;
    const bounds = L.latLngBounds([]);
    pins.current.forEach(marker => bounds.extend(marker.getLatLng()));
    const center = point(centerLat, centerLng);
    if (center) bounds.extend(center);
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [36, 44], maxZoom: 15, animate: false });
    else map.fitWorld({ animate: false });
    adjusted.current = false;
  }, [map, centerLat, centerLng, adjusted]);

  useEffect(() => {
    if (!map) return;
    const fit = () => { if (!adjusted.current && !selectedDonationId) recenter(); };
    map.on('resize', fit);
    return () => { map.off('resize', fit); };
  }, [map, adjusted, selectedDonationId, recenter]);

  useEffect(() => {
    if (!map || !device) return;
    const layer = L.layerGroup().addTo(map);
    accuracyCircle(device).addTo(layer);
    L.circleMarker([device.lat, device.lng], { color: 'white', fillColor: '#183D2B', fillOpacity: 1, radius: 8 })
      .bindTooltip('My location').addTo(layer);
    return () => { layer.remove(); };
  }, [map, device]);

  useEffect(() => {
    if (!map) return;
    const markers = pins.current;
    return () => { markers.clear(); };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    // Helper for custom SVG pin
    const createPinIcon = (color: string, label: string, isSelected: boolean) => {
      const size = isSelected ? 38 : 30;
      const svg = `
        <svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="16" cy="16" r="14" fill="${color}" stroke="#FFFFFF" stroke-width="2.5" />
          <circle cx="16" cy="16" r="5" fill="#FFFFFF" />
        </svg>
      `;
      return L.divIcon({
        className: 'custom-leaflet-marker',
        html: `<div style="display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.25)); cursor:pointer;" title="${escapeHtml(label)}">${svg}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });
    };

    const removed = new Set(pins.current.keys());
    let changed = false;

    donations.forEach((donation) => {
      if (!point(donation.donorLat, donation.donorLng)) return;
      const isSelected = donation.id === selectedDonationId;
      const pinColor = donation.status === 'available' ? '#183D2B' : '#C77A54';

      removed.delete(donation.id);
      let marker = pins.current.get(donation.id);
      const position: L.LatLngTuple = [donation.donorLat, donation.donorLng];
      if (!marker) {
        marker = L.marker(position, {
          title: donation.foodName,
          icon: createPinIcon(pinColor, donation.foodName, isSelected),
        }).addTo(map);
        const id = donation.id;
        marker.on('click', () => select.current?.(id));
        pins.current.set(id, marker);
        changed = true;
      } else {
        if (!marker.getLatLng().equals(position)) {
          marker.setLatLng(position);
          changed = true;
        }
        const icon = createPinIcon(pinColor, donation.foodName, isSelected);
        if ((marker.options.icon as L.DivIcon).options.html !== icon.options.html) {
          marker.options.title = donation.foodName;
          marker.setIcon(icon);
        }
      }

      const effectiveKg = donation.quantity.pickupConfirmedKg || donation.quantity.measuredKg || donation.quantity.donorEstimatedKg;

      const html = `
        <div style="font-family: 'Plus Jakarta Sans', sans-serif; font-size: 13px; max-width: 200px; padding: 2px;">
          <p style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #647C50; margin: 0 0 2px 0;">
            ${escapeHtml(donation.donorType)} · ${escapeHtml(donation.status.toUpperCase())}
          </p>
          <h4 style="font-family: 'Playfair Display', serif; font-size: 16px; font-weight: bold; color: #183D2B; margin: 0 0 4px 0;">
            ${escapeHtml(donation.foodName)}
          </h4>
          <p style="color: #50544C; margin: 0 0 8px 0; font-size: 12px;">
            ${escapeHtml(donation.donorName)}
          </p>
          <div style="display: flex; gap: 8px; font-size: 11px; color: #252923; margin-bottom: 8px; border-top: 1px solid #E2DFD2; padding-top: 6px;">
            <span><strong>${effectiveKg} kg</strong> surplus</span>
            <span>·</span>
            <span>~${donation.quantity.servingsEstimate} meals</span>
          </div>
          <p style="margin: 0; font-size: 11px; color: #647C50;">
            Holding: ${escapeHtml(donation.safety.storageCondition.replace('_', ' '))} (${donation.safety.temperatureCelsius ?? '--'}°C)
          </p>
        </div>
      `;
      if (!marker.getPopup()) marker.bindPopup(html);
      else if (marker.getPopup()?.getContent() !== html) marker.setPopupContent(html);
    });

    removed.forEach(id => {
      pins.current.get(id)?.remove();
      pins.current.delete(id);
    });

    const selected = selectedDonationId && pins.current.get(selectedDonationId);
    if (selected && selectedDonationId !== previousSelection.current) {
      map.setView(selected.getLatLng(), Math.max(zoom, 15), { animate: false });
      adjusted.current = true;
      selected.openPopup();
    } else if (map.getZoom() === undefined || (!adjusted.current && (changed || removed.size))) {
      recenter();
    }
    previousSelection.current = selectedDonationId;
  }, [map, donations, selectedDonationId, zoom, adjusted, recenter]);

  return (
    <div className="flex flex-col h-full w-full bg-[#F7F6F0] rounded-lg overflow-hidden border border-[#E2DFD2]">
      <div className="flex-1 min-h-0">{canvas('Donation pickups')}</div>
      <div className="flex items-center flex-wrap gap-2 p-2 text-xs text-[#183D2B]">
        <button type="button" className={mapButton} disabled={locating} onClick={() => locateMe(setDevice)}>
          {locating ? 'Locating…' : 'My location'}
        </button>
        <button type="button" className={mapButton} onClick={recenter}>Recenter</button>
        {device && <span>GPS ±{Math.ceil(device.accuracy)} m</span>}
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-[#183D2B]" />Available</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-[#C77A54]" />Reserved</span>
        {message && <span role="alert">{message}</span>}
      </div>
    </div>
  );
};
