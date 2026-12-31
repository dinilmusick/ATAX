import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchLiveWeather,
  geocodeCity,
  isCacheMatchingCity,
  isLocationCoordinatesValid,
  resolveUserLocation,
  searchCityLocations,
} from './weatherService';

test('resolveUserLocation marks unknown timezones for geocoding instead of defaulting to Cupertino coords', () => {
  const unknown = resolveUserLocation('Asia/Colombo');
  assert.equal(unknown.city, 'Colombo');
  assert.equal(unknown.needsGeocoding, true);
  assert.equal(isLocationCoordinatesValid(unknown), false);

  const known = resolveUserLocation('Asia/Tokyo');
  assert.equal(known.city, 'Tokyo');
  assert.equal(isLocationCoordinatesValid(known), true);
});

test('isCacheMatchingCity compares city names case-insensitively', () => {
  const snap = {
    tempF: 84,
    tempC: 29,
    feelsLikeF: 90,
    feelsLikeC: 32,
    condition: 'Clear',
    iconName: 'sun' as const,
    highF: 88,
    lowF: 76,
    highC: 31,
    lowC: 24,
    humidity: 70,
    windMph: 8,
    windKmh: 13,
    city: 'Colombo',
    isDay: true,
    lastUpdated: Date.now(),
  };
  assert.equal(isCacheMatchingCity(snap, 'colombo'), true);
  assert.equal(isCacheMatchingCity(snap, '  COLOMBO  '), true);
  assert.equal(isCacheMatchingCity(snap, 'Cupertino'), false);
});

test('geocodeCity and fetchLiveWeather resolve unverified city coordinates before requesting forecast', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('geocoding-api.open-meteo.com')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              name: 'Kyoto',
              latitude: 35.0116,
              longitude: 135.7681,
              country: 'Japan',
              admin1: 'Kyoto',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('api.open-meteo.com/v1/forecast')) {
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: 14,
            apparent_temperature: 13,
            is_day: 1,
            weather_code: 2,
            relative_humidity_2m: 55,
            wind_speed_10m: 9,
          },
          daily: {
            temperature_2m_max: [18],
            temperature_2m_min: [9],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const hits = await searchCityLocations('Kyoto', { fetcher: fakeFetch });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].lat, 35.0116);
  assert.equal(hits[0].lon, 135.7681);

  const geo = await geocodeCity('Kyoto', { fetcher: fakeFetch });
  assert.ok(geo);

  const weather = await fetchLiveWeather(
    { city: 'Kyoto', lat: Number.NaN, lon: Number.NaN, needsGeocoding: true },
    fakeFetch,
  );
  assert.equal(weather.city, 'Kyoto');
  assert.equal(weather.tempC, 14);
  assert.equal(weather.condition, 'Partly Cloudy');
  assert.ok(calls.some((u) => u.includes('latitude=35.0116&longitude=135.7681')));
});
