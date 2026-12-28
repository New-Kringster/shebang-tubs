import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryAt, globePoint, onGlobe, places } from '../web/world.js';

test('the world in squares knows its countries, down to the smallest', () => {
  for (const [lat, lon, code] of [[40, -99, 'US'], [-25, 134, 'AU'], [62, 100, 'RU'], [66, -175, 'RU'], [52.5, 13.4, 'DE'], [1.3, 103.8, 'SG'], [22.4, 114.1, 'HK'], [4, -53, 'GF'], [45.3, 34.3, 'UA'], [0, -30, '']] as const) assert.equal(countryAt(lat, lon), code, `${lat}, ${lon}`);
  assert.ok(places.size > 240);
  for (const [code, p] of places) assert.ok(Math.abs(p.lat) <= 84 && Math.abs(p.lon) <= 180, code);
});

test('a place is found again under its own dot, however the globe is turned and however far it is opened', () => {
  for (const roll of [1, 0.7, 0.4, 0.001])
    for (const view of [{ lat: 0, lon: 0 }, { lat: 35, lon: 170 }, { lat: -50, lon: -120 }])
      for (const [lat, lon] of [[1.3, 103.8], [40, -99], [-41, 175], [60, 10]] as const) {
        const p = onGlobe(lat, lon, view, roll);
        if (p.z < 0.05) continue;
        const back = globePoint(p.x, p.y, view, roll)!;
        assert.ok(Math.abs(back.lat - lat) < 1e-4 && Math.abs(back.lon - lon) < 1e-4, `${lat}, ${lon} at ${roll}`);
      }
  assert.equal(globePoint(0.8, 0.8, { lat: 0, lon: 0 }), null, 'off the globe');
  // Open, it is the flat map: a degree is as wide everywhere.
  const flat = onGlobe(60, 90, { lat: 0, lon: 0 }, 0.001);
  assert.ok(Math.abs(flat.x - Math.PI / 2) < 1e-4 && Math.abs(flat.y + Math.PI / 3) < 1e-4);
});
