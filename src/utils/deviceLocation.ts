export interface DeviceFix {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export function point(lat?: number, lng?: number): [number, number] | undefined {
  if (typeof lat === 'number' && typeof lng === 'number' &&
      Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return [lat, lng];
}

export const gpsOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };

export function deviceFix({ coords, timestamp }: GeolocationPosition): DeviceFix | undefined {
  const { latitude: lat, longitude: lng, accuracy } = coords;
  if (point(lat, lng) && accuracy > 0 && accuracy <= 5000 &&
      timestamp >= Date.now() - 20000 && timestamp <= Date.now() + 5000) {
    return { lat, lng, accuracy, timestamp };
  }
}

export function locationError(error?: GeolocationPositionError) {
  if (error?.code === 1) return 'Location permission denied. Allow location in browser settings and try again.';
  if (error?.code === 3) return 'Location timed out. Try again with a clearer signal.';
  return 'Location unavailable. Check device location services and use HTTPS.';
}

export function locate() {
  return new Promise<DeviceFix>((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error(locationError()));
    navigator.geolocation.getCurrentPosition(position => {
      const fix = deviceFix(position);
      if (fix) resolve(fix);
      else reject(new Error('GPS reading too old or inaccurate. Try again.'));
    }, error => reject(new Error(locationError(error))), gpsOptions);
  });
}
