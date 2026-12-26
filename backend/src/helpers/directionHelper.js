const OSRM_BASE = 'https://router.project-osrm.org';

export async function getRouteDirections(fromLat, fromLng, toLat, toLng) {
  const coordinates = [fromLat, fromLng, toLat, toLng].map(Number);
  if (!coordinates.every(Number.isFinite)) return null;
  [fromLat, fromLng, toLat, toLng] = coordinates;
  if (Math.abs(fromLat) > 90 || Math.abs(toLat) > 90 || Math.abs(fromLng) > 180 || Math.abs(toLng) > 180) return null;

  try {
    const url = `${OSRM_BASE}/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;

    const data = await res.json();
    if (!data.routes || !data.routes.length) return null;

    const route = data.routes[0];
    const step = route.legs[0];

    return {
      distance_km: parseFloat((route.distance / 1000).toFixed(2)),
      duration_minutes: route.duration <= 0 ? 0 : Math.max(1, Math.round(route.duration / 60)),
      source: 'osrm',
      geometry: route.geometry,
      steps: step.steps.map(s => ({
        instruction: s.maneuver.type === 'depart'
          ? 'Head out'
          : s.maneuver.type === 'arrive'
            ? 'Arrive at destination'
            : `${s.maneuver.modifier || ''} on ${s.name || 'road'}`.trim(),
        distance_km: parseFloat((s.distance / 1000).toFixed(2)),
        duration_minutes: Math.max(1, Math.round(s.duration / 60)),
        maneuver: s.maneuver.type,
      })),
    };
  } catch (err) {
    console.error('[OSRM] Route fetch failed:', err.message);
    return null;
  }
}
