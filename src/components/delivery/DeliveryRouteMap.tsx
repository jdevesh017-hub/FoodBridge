import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { resolveBackendMode } from '../../backend/config';
import { useDeliveryGps } from '../../hooks/useDeliveryGps';
import { haversineKm } from '../../services/volunteerService';
import type { FoodDonation } from '../../types';
import { point, type DeviceFix } from '../../utils/deviceLocation';
import { accuracyCircle, mapButton, pin, useCartoMap } from '../map/useCartoMap';

interface Props {
  donation: FoodDonation;
  volunteer?: boolean;
}

export default function DeliveryRouteMap({ donation, volunteer = false }: Props) {
  const pickup = point(donation.donorLat, donation.donorLng);
  const destination = point(donation.ngoLat, donation.ngoLng);
  if (!pickup || !destination) return <p>Delivery locations unavailable.</p>;
  const demo = resolveBackendMode() === 'local_demo';
  const active = ['assigned', 'arrived_at_donor', 'picked_up', 'in_transit'].includes(donation.status);
  const assignment = active && !demo ? donation.assignmentId : undefined;
  // Remount on assignment or consent eligibility changes, including arrival.
  return <TripMap key={assignment ?? donation.id} {...{ donation, volunteer, pickup, destination, assignment, demo }} />;
}

function TripMap({ donation, volunteer, pickup, destination, assignment, demo }: Props & {
  pickup: [number, number]; destination: [number, number]; assignment?: string; demo: boolean;
}) {
  const { map, adjusted, canvas, locateMe, locating, message } = useCartoMap();
  const { reading, sharing, status, online, toggle } = useDeliveryGps(assignment, !!volunteer);
  const [device, setDevice] = useState<DeviceFix>();
  const fitted = useRef(false);
  const volunteerMarker = useRef<L.Marker | null>(null);
  const accuracy = useRef<L.Circle | null>(null);
  const [pLat, pLng] = pickup;
  const [nLat, nLng] = destination;
  const collecting = ['reserved', 'assigned', 'arrived_at_donor'].includes(donation.status);
  const target = collecting ? pickup : destination;
  const local = !sharing ? device : undefined;
  const current = reading ?? (volunteer ? local : undefined);
  const distance = current && haversineKm(current.lat, current.lng, ...target);

  const recenter = useCallback(() => {
    if (!map) return;
    const bounds = L.latLngBounds([[pLat, pLng], [nLat, nLng]]);
    if (reading) bounds.extend([reading.lat, reading.lng]);
    map.fitBounds(bounds, { paddingTopLeft: [44, 32], paddingBottomRight: [32, 55], maxZoom: 16, animate: false });
    // Leaflet also emits zoomstart for a programmatic fit.
    adjusted.current = false;
  }, [map, adjusted, pLat, pLng, nLat, nLng, reading]);

  useEffect(() => {
    if (!map) return;
    const layer = L.layerGroup().addTo(map);
    L.marker([pLat, pLng], { icon: pin('P'), title: 'Donor pickup' }).bindTooltip('Donor pickup').addTo(layer);
    L.marker([nLat, nLng], { icon: pin('N'), title: 'NGO destination' }).bindTooltip('NGO destination').addTo(layer);
    return () => { layer.remove(); };
  }, [map, pLat, pLng, nLat, nLng]);

  useEffect(() => {
    if (!map) return;
    const fitIfUntouched = () => { if (!adjusted.current) recenter(); };
    if (map.getZoom() === undefined || (reading && !fitted.current)) fitIfUntouched();
    if (reading) fitted.current = true;
    map.on('resize', fitIfUntouched);
    return () => { map.off('resize', fitIfUntouched); };
  }, [map, adjusted, recenter, reading]);

  useEffect(() => {
    if (!map || !local) return;
    const layer = L.layerGroup().addTo(map);
    accuracyCircle(local).addTo(layer);
    L.circleMarker([local.lat, local.lng], { color: 'white', fillColor: '#183D2B', radius: 8, fillOpacity: 1 })
      .bindTooltip('My location').addTo(layer);
    return () => { layer.remove(); };
  }, [map, local]);

  useEffect(() => {
    if (!map || !reading) {
      volunteerMarker.current?.remove();
      accuracy.current?.remove();
      volunteerMarker.current = accuracy.current = null;
      return;
    }
    const position: L.LatLngTuple = [reading.lat, reading.lng];
    volunteerMarker.current ??= L.marker(position, { icon: pin('V'), title: 'Volunteer GPS', zIndexOffset: 500 })
      .bindTooltip('Volunteer GPS').addTo(map);
    accuracy.current ??= accuracyCircle(reading).addTo(map);
    volunteerMarker.current.setLatLng(position);
    accuracy.current.setLatLng(position).setRadius(reading.accuracy);
  }, [map, reading]);

  return (
    <section aria-label="Delivery map" className="bg-[#F7F6F0] text-xs text-[#252923]">
      <div className="h-[246px] sm:h-[300px]">{canvas('Pickup, destination and volunteer location')}</div>
      <div className="space-y-2.5 p-3">
        <div className="flex items-center flex-wrap gap-x-3 gap-y-1 font-semibold">
          <span className="text-[#183D2B]">P · Pickup</span>
          <span className="text-[#994A2C]">N · NGO</span>
          {reading && <span className="text-[#526633]">V · Volunteer</span>}
        </div>
        <div role="status" className="leading-relaxed">
          <strong className="text-[#183D2B]">{demo ? 'Demo · No live sharing' : assignment ? status : 'Tracking inactive'}</strong>
          {reading && <> · GPS ±{Math.ceil(reading.accuracy)} m · Updated {new Date(reading.timestamp).toLocaleTimeString()}</>}
          {local && <p>My location · ±{Math.ceil(local.accuracy)} m · {new Date(local.timestamp).toLocaleTimeString()} · Private</p>}
          {distance !== undefined && <p>{distance.toFixed(2)} km straight-line to {collecting ? 'pickup' : 'NGO'}</p>}
          {message && <p>{message}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {volunteer && assignment && (
            <button type="button" disabled={!sharing && (!online || locating)} onClick={() => { setDevice(undefined); toggle(); }}
              className={`min-h-10 px-3 py-2 rounded-lg font-semibold text-white cursor-pointer disabled:opacity-60 ${sharing ? 'bg-[#994A2C]' : 'bg-[#183D2B]'}`}>
              {sharing ? 'Stop Sharing' : 'Start Sharing'}
            </button>
          )}
          {!sharing && <button type="button" className={mapButton} disabled={locating} onClick={() => locateMe(setDevice)}>{locating ? 'Locating…' : 'My location'}</button>}
          <button type="button" className={mapButton} onClick={recenter}>Recenter</button>
          <a className={mapButton + ' inline-flex items-center'} target="_blank" rel="noopener noreferrer"
            href={`https://www.google.com/maps/dir/?api=1&destination=${target.join(',')}`}>Open in Google Maps</a>
        </div>
        {volunteer && assignment && <p className="leading-relaxed text-[#50544C]">
          Only this donor and NGO can follow you. Keep this map open. Locking your phone or switching apps may pause GPS.
          Closing the map or reaching the NGO ends sharing. Offline readings expire within one minute.
        </p>}
      </div>
    </section>
  );
}
