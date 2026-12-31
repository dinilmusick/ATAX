/**
 * Real-time Apple-aesthetic weather service and condition mapper.
 * Provides live weather via Open-Meteo with automatic timezone geolocation,
 * user-configurable city selection in Settings, metric/imperial conversions,
 * and resilient offline fallbacks.
 */

export type WeatherUnit = 'F' | 'C';

export type WeatherIconKind =
  | 'sun'
  | 'moon'
  | 'cloud-sun'
  | 'cloud-moon'
  | 'cloud'
  | 'cloud-fog'
  | 'cloud-drizzle'
  | 'cloud-rain'
  | 'cloud-snow'
  | 'cloud-lightning';

export interface WeatherConditionInfo {
  code: number;
  title: string;
  iconName: WeatherIconKind;
}

export interface WeatherSnapshot {
  tempF: number;
  tempC: number;
  feelsLikeF: number;
  feelsLikeC: number;
  condition: string;
  iconName: WeatherIconKind;
  highF: number;
  lowF: number;
  highC: number;
  lowC: number;
  humidity: number;
  windMph: number;
  windKmh: number;
  city: string;
  isDay: boolean;
  lastUpdated: number;
}

export interface LocationCoordinates {
  city: string;
  lat: number;
  lon: number;
  country?: string;
  region?: string;
  needsGeocoding?: boolean;
}

export const POPULAR_CITIES: LocationCoordinates[] = [
  { city: 'Cupertino', lat: 37.323, lon: -122.0322, country: 'USA' },
  { city: 'San Francisco', lat: 37.7749, lon: -122.4194, country: 'USA' },
  { city: 'New York', lat: 40.7128, lon: -74.006, country: 'USA' },
  { city: 'Los Angeles', lat: 34.0522, lon: -118.2437, country: 'USA' },
  { city: 'Chicago', lat: 41.8781, lon: -87.6298, country: 'USA' },
  { city: 'Seattle', lat: 47.6062, lon: -122.3321, country: 'USA' },
  { city: 'Austin', lat: 30.2672, lon: -97.7431, country: 'USA' },
  { city: 'Miami', lat: 25.7617, lon: -80.1918, country: 'USA' },
  { city: 'Denver', lat: 39.7392, lon: -104.9903, country: 'USA' },
  { city: 'Toronto', lat: 43.6532, lon: -79.3832, country: 'Canada' },
  { city: 'Vancouver', lat: 49.2827, lon: -123.1207, country: 'Canada' },
  { city: 'London', lat: 51.5074, lon: -0.1278, country: 'UK' },
  { city: 'Paris', lat: 48.8566, lon: 2.3522, country: 'France' },
  { city: 'Berlin', lat: 52.52, lon: 13.405, country: 'Germany' },
  { city: 'Rome', lat: 41.9028, lon: 12.4964, country: 'Italy' },
  { city: 'Madrid', lat: 40.4168, lon: -3.7038, country: 'Spain' },
  { city: 'Amsterdam', lat: 52.3676, lon: 4.9041, country: 'Netherlands' },
  { city: 'Zurich', lat: 47.3769, lon: 8.5417, country: 'Switzerland' },
  { city: 'Dublin', lat: 53.3498, lon: -6.2603, country: 'Ireland' },
  { city: 'Tokyo', lat: 35.6762, lon: 139.6503, country: 'Japan' },
  { city: 'Seoul', lat: 37.5665, lon: 126.978, country: 'South Korea' },
  { city: 'Singapore', lat: 1.3521, lon: 103.8198, country: 'Singapore' },
  { city: 'Hong Kong', lat: 22.3193, lon: 114.1694, country: 'Hong Kong' },
  { city: 'Taipei', lat: 25.033, lon: 121.5654, country: 'Taiwan' },
  { city: 'Sydney', lat: -33.8688, lon: 151.2093, country: 'Australia' },
  { city: 'Melbourne', lat: -37.8136, lon: 144.9631, country: 'Australia' },
  { city: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'India' },
  { city: 'Delhi', lat: 28.6139, lon: 77.209, country: 'India' },
  { city: 'Dubai', lat: 25.2048, lon: 55.2708, country: 'UAE' },
  { city: 'São Paulo', lat: -23.5505, lon: -46.6333, country: 'Brazil' },
  { city: 'Auckland', lat: -36.8485, lon: 174.7633, country: 'New Zealand' },
  { city: 'Honolulu', lat: 21.3069, lon: -157.8583, country: 'USA' },
];

const TIMEZONE_LOCATION_MAP: Record<string, LocationCoordinates> = {
  'America/Los_Angeles': { city: 'Cupertino', lat: 37.323, lon: -122.0322, country: 'USA' },
  'America/New_York': { city: 'New York', lat: 40.7128, lon: -74.006, country: 'USA' },
  'America/Chicago': { city: 'Chicago', lat: 41.8781, lon: -87.6298, country: 'USA' },
  'America/Denver': { city: 'Denver', lat: 39.7392, lon: -104.9903, country: 'USA' },
  'America/Phoenix': { city: 'Phoenix', lat: 33.4484, lon: -112.074, country: 'USA' },
  'America/Detroit': { city: 'Detroit', lat: 42.3314, lon: -83.0458, country: 'USA' },
  'America/Indiana/Indianapolis': { city: 'Indianapolis', lat: 39.7684, lon: -86.1581, country: 'USA' },
  'America/Toronto': { city: 'Toronto', lat: 43.6532, lon: -79.3832, country: 'Canada' },
  'America/Vancouver': { city: 'Vancouver', lat: 49.2827, lon: -123.1207, country: 'Canada' },
  'America/Montreal': { city: 'Montreal', lat: 45.5017, lon: -73.5673, country: 'Canada' },
  'America/Sao_Paulo': { city: 'São Paulo', lat: -23.5505, lon: -46.6333, country: 'Brazil' },
  'America/Mexico_City': { city: 'Mexico City', lat: 19.4326, lon: -99.1332, country: 'Mexico' },
  'Europe/London': { city: 'London', lat: 51.5074, lon: -0.1278, country: 'UK' },
  'Europe/Paris': { city: 'Paris', lat: 48.8566, lon: 2.3522, country: 'France' },
  'Europe/Berlin': { city: 'Berlin', lat: 52.52, lon: 13.405, country: 'Germany' },
  'Europe/Rome': { city: 'Rome', lat: 41.9028, lon: 12.4964, country: 'Italy' },
  'Europe/Madrid': { city: 'Madrid', lat: 40.4168, lon: -3.7038, country: 'Spain' },
  'Europe/Amsterdam': { city: 'Amsterdam', lat: 52.3676, lon: 4.9041, country: 'Netherlands' },
  'Europe/Zurich': { city: 'Zurich', lat: 47.3769, lon: 8.5417, country: 'Switzerland' },
  'Europe/Stockholm': { city: 'Stockholm', lat: 59.3293, lon: 18.0686, country: 'Sweden' },
  'Europe/Dublin': { city: 'Dublin', lat: 53.3498, lon: -6.2603, country: 'Ireland' },
  'Asia/Tokyo': { city: 'Tokyo', lat: 35.6762, lon: 139.6503, country: 'Japan' },
  'Asia/Seoul': { city: 'Seoul', lat: 37.5665, lon: 126.978, country: 'South Korea' },
  'Asia/Shanghai': { city: 'Shanghai', lat: 31.2304, lon: 121.4737, country: 'China' },
  'Asia/Hong_Kong': { city: 'Hong Kong', lat: 22.3193, lon: 114.1694, country: 'Hong Kong' },
  'Asia/Singapore': { city: 'Singapore', lat: 1.3521, lon: 103.8198, country: 'Singapore' },
  'Asia/Taipei': { city: 'Taipei', lat: 25.033, lon: 121.5654, country: 'Taiwan' },
  'Asia/Kolkata': { city: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'India' },
  'Asia/Dubai': { city: 'Dubai', lat: 25.2048, lon: 55.2708, country: 'UAE' },
  'Australia/Sydney': { city: 'Sydney', lat: -33.8688, lon: 151.2093, country: 'Australia' },
  'Australia/Melbourne': { city: 'Melbourne', lat: -37.8136, lon: 144.9631, country: 'Australia' },
  'Pacific/Auckland': { city: 'Auckland', lat: -36.8485, lon: 174.7633, country: 'New Zealand' },
  'Pacific/Honolulu': { city: 'Honolulu', lat: 21.3069, lon: -157.8583, country: 'USA' },
};

export const DEFAULT_FALLBACK_LOCATION: LocationCoordinates = {
  city: 'Cupertino',
  lat: 37.323,
  lon: -122.0322,
  country: 'USA',
};

export const DEFAULT_FALLBACK_WEATHER: WeatherSnapshot = {
  tempF: 72,
  tempC: 22,
  feelsLikeF: 71,
  feelsLikeC: 22,
  condition: 'Partly Cloudy',
  iconName: 'cloud-sun',
  highF: 76,
  lowF: 58,
  highC: 24,
  lowC: 14,
  humidity: 48,
  windMph: 7,
  windKmh: 11,
  city: 'Cupertino',
  isDay: true,
  lastUpdated: 0,
};

export function celsiusToFahrenheit(c: number): number {
  return Math.round((c * 9) / 5 + 32);
}

export function fahrenheitToCelsius(f: number): number {
  return Math.round(((f - 32) * 5) / 9);
}

export function resolveUserLocation(timezone?: string): LocationCoordinates {
  const tz = timezone || (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '');
  if (tz && TIMEZONE_LOCATION_MAP[tz]) {
    return TIMEZONE_LOCATION_MAP[tz];
  }
  // Approximate name from IANA timezone and flag for geocoding so we never fetch Cupertino weather for another city
  if (tz.includes('/')) {
    const parts = tz.split('/');
    const rawCity = (parts[parts.length - 1] || '').replace(/_/g, ' ').trim();
    if (rawCity) {
      const popularMatch = POPULAR_CITIES.find(
        (c) => c.city.toLowerCase() === rawCity.toLowerCase(),
      );
      if (popularMatch) return popularMatch;
      return {
        city: rawCity,
        lat: Number.NaN,
        lon: Number.NaN,
        needsGeocoding: true,
      };
    }
  }
  return DEFAULT_FALLBACK_LOCATION;
}

export function resolveDefaultUnit(timezone?: string): WeatherUnit {
  const tz = timezone || (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '');
  if (tz.startsWith('America/') && !tz.includes('Sao_Paulo') && !tz.includes('Buenos_Aires')) {
    return 'F';
  }
  return 'C';
}

/**
 * Maps WMO weather interpretation code to Apple-style title and icon.
 */
export function getWeatherConditionInfo(code: number, isDay = true): WeatherConditionInfo {
  switch (code) {
    case 0:
      return { code, title: 'Clear', iconName: isDay ? 'sun' : 'moon' };
    case 1:
      return { code, title: 'Mostly Clear', iconName: isDay ? 'sun' : 'moon' };
    case 2:
      return { code, title: 'Partly Cloudy', iconName: isDay ? 'cloud-sun' : 'cloud-moon' };
    case 3:
      return { code, title: 'Overcast', iconName: 'cloud' };
    case 45:
    case 48:
      return { code, title: 'Foggy', iconName: 'cloud-fog' };
    case 51:
    case 53:
    case 55:
      return { code, title: 'Drizzle', iconName: 'cloud-drizzle' };
    case 56:
    case 57:
      return { code, title: 'Freezing Drizzle', iconName: 'cloud-drizzle' };
    case 61:
    case 63:
      return { code, title: 'Rain', iconName: 'cloud-rain' };
    case 65:
      return { code, title: 'Heavy Rain', iconName: 'cloud-rain' };
    case 66:
    case 67:
      return { code, title: 'Freezing Rain', iconName: 'cloud-rain' };
    case 71:
    case 73:
    case 75:
    case 77:
      return { code, title: 'Snow', iconName: 'cloud-snow' };
    case 80:
    case 81:
    case 82:
      return { code, title: 'Rain Showers', iconName: 'cloud-rain' };
    case 85:
    case 86:
      return { code, title: 'Snow Showers', iconName: 'cloud-snow' };
    case 95:
      return { code, title: 'Thunderstorm', iconName: 'cloud-lightning' };
    case 96:
    case 99:
      return { code, title: 'Severe Thunderstorm', iconName: 'cloud-lightning' };
    default:
      return { code, title: 'Partly Cloudy', iconName: isDay ? 'cloud-sun' : 'cloud-moon' };
  }
}

const WEATHER_CACHE_KEY = 'atax_apple_weather_cache_v1';
const WEATHER_UNIT_KEY = 'atax_apple_weather_unit';
const WEATHER_CITY_KEY = 'atax_apple_weather_selected_city';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export function normalizeCityName(city: string): string {
  return String(city || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isLocationCoordinatesValid(loc: LocationCoordinates | null | undefined): boolean {
  return Boolean(
    loc &&
      !loc.needsGeocoding &&
      Number.isFinite(loc.lat) &&
      Number.isFinite(loc.lon) &&
      Math.abs(loc.lat) <= 90 &&
      Math.abs(loc.lon) <= 180,
  );
}

export function isCacheMatchingCity(
  cached: WeatherSnapshot | null | undefined,
  expectedCity?: string | null,
): boolean {
  if (!cached) return false;
  if (!expectedCity) return true;
  return normalizeCityName(cached.city) === normalizeCityName(expectedCity);
}

export async function searchCityLocations(
  query: string,
  options?: { count?: number; fetcher?: typeof fetch },
): Promise<LocationCoordinates[]> {
  const trimmed = String(query || '').trim();
  if (!trimmed) return [];
  const count = Math.max(1, Math.min(10, options?.count ?? 6));
  const fetcher = options?.fetcher || fetch;

  // Check popular cities first for instant exact hits while still querying geocoding for full coverage
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=${count}&language=en&format=json`;
    const res = await fetcher(url, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = (await res.json()) as {
        results?: Array<{
          name?: string;
          latitude?: number;
          longitude?: number;
          country?: string;
          admin1?: string;
        }>;
      };
      const results = Array.isArray(data.results) ? data.results : [];
      const mapped = results
        .filter(
          (r) =>
            typeof r.name === 'string' &&
            typeof r.latitude === 'number' &&
            typeof r.longitude === 'number',
        )
        .map((r) => ({
          city: String(r.name),
          lat: Number(r.latitude),
          lon: Number(r.longitude),
          ...(r.country ? { country: String(r.country) } : {}),
          ...(r.admin1 ? { region: String(r.admin1) } : {}),
          needsGeocoding: false,
        }));
      if (mapped.length > 0) return mapped;
    }
  } catch {
    // Fall through to local popular city match
  }

  const needle = normalizeCityName(trimmed);
  return POPULAR_CITIES.filter((c) => normalizeCityName(c.city).includes(needle)).slice(0, count);
}

export async function geocodeCity(
  query: string,
  options?: { fetcher?: typeof fetch },
): Promise<LocationCoordinates | null> {
  const matches = await searchCityLocations(query, { count: 1, fetcher: options?.fetcher });
  return matches[0] ?? null;
}

export function loadCachedWeather(expectedCity?: string | null): WeatherSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WeatherSnapshot;
    if (parsed && typeof parsed.tempF === 'number' && typeof parsed.condition === 'string') {
      if (!isCacheMatchingCity(parsed, expectedCity)) {
        return null;
      }
      return parsed;
    }
  } catch {
    // Ignore invalid JSON
  }
  return null;
}

export function saveCachedWeather(snapshot: WeatherSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota error
  }
}

export function loadSavedWeatherUnit(): WeatherUnit {
  if (typeof window === 'undefined') return 'F';
  try {
    const saved = localStorage.getItem(WEATHER_UNIT_KEY);
    if (saved === 'F' || saved === 'C') return saved;
  } catch {
    // Ignore storage error
  }
  return resolveDefaultUnit();
}

export function saveWeatherUnit(unit: WeatherUnit): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(WEATHER_UNIT_KEY, unit);
    window.dispatchEvent(new CustomEvent('atax:weather-unit-changed', { detail: unit }));
  } catch {
    // Ignore storage error
  }
}

/**
 * Loads the user-selected city from Settings (or null for automatic timezone resolution).
 */
export function loadSelectedCity(): LocationCoordinates | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(WEATHER_CITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocationCoordinates;
    if (
      parsed &&
      typeof parsed.city === 'string' &&
      parsed.city.trim().length > 0 &&
      typeof parsed.lat === 'number' &&
      typeof parsed.lon === 'number'
    ) {
      return parsed;
    }
  } catch {
    // Ignore corrupted entry
  }
  return null;
}

/**
 * Saves or clears the user-selected city from Settings and notifies listeners to refresh immediately.
 */
export function saveSelectedCity(location: LocationCoordinates | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (location) {
      localStorage.setItem(WEATHER_CITY_KEY, JSON.stringify(location));
    } else {
      localStorage.removeItem(WEATHER_CITY_KEY);
    }
    // Invalidate stale cache so new coordinates immediately fetch
    localStorage.removeItem(WEATHER_CACHE_KEY);
    window.dispatchEvent(new CustomEvent('atax:weather-city-changed', { detail: location }));
  } catch {
    // Ignore storage error
  }
}

/**
 * Resolves current active location: explicitly configured user city from Settings takes priority,
 * otherwise falls back to local timezone lookup.
 */
export function resolveActiveLocation(): LocationCoordinates {
  const configured = loadSelectedCity();
  if (configured) return configured;
  return resolveUserLocation();
}

/**
 * Fetches live weather from Open-Meteo for the resolved coordinates.
 * Geocodes city names automatically when coordinates are missing or unverified.
 * Returns cached snapshot only when fresh (< 15 mins) and matching the active city.
 */
export async function fetchLiveWeather(
  customLoc?: LocationCoordinates,
  fetcher: typeof fetch = fetch,
): Promise<WeatherSnapshot> {
  let loc = customLoc || resolveActiveLocation();
  const now = Date.now();

  if (!isLocationCoordinatesValid(loc)) {
    const resolved = await geocodeCity(loc.city, { fetcher });
    if (resolved) {
      loc = resolved;
      // Only update saved city if the user explicitly chose this city and it lacked coordinates
      const saved = loadSelectedCity();
      if (saved && normalizeCityName(saved.city) === normalizeCityName(loc.city) && !isLocationCoordinatesValid(saved)) {
        try {
          if (typeof window !== 'undefined') {
            localStorage.setItem(WEATHER_CITY_KEY, JSON.stringify(resolved));
          }
        } catch {
          // ignore storage write error
        }
      }
    } else {
      return {
        ...DEFAULT_FALLBACK_WEATHER,
        city: loc.city,
        condition: 'Location unavailable',
        lastUpdated: now,
      };
    }
  }

  const cached = loadCachedWeather(loc.city);

  // If cache is fresh and matches the active city, return it
  if (cached && now - cached.lastUpdated < CACHE_TTL_MS && isCacheMatchingCity(cached, loc.city)) {
    return cached;
  }

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat.toFixed(4)}&longitude=${loc.lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto`;
    const res = await fetcher(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      return cached || { ...DEFAULT_FALLBACK_WEATHER, city: loc.city, condition: 'Unavailable', lastUpdated: now };
    }

    const data = await res.json();
    const current = data.current || {};
    const daily = data.daily || {};

    const tempC = Math.round(Number(current.temperature_2m ?? 22));
    const tempF = celsiusToFahrenheit(tempC);

    const feelsLikeC = Math.round(Number(current.apparent_temperature ?? tempC));
    const feelsLikeF = celsiusToFahrenheit(feelsLikeC);

    const highC = Math.round(Number(daily.temperature_2m_max?.[0] ?? tempC + 3));
    const lowC = Math.round(Number(daily.temperature_2m_min?.[0] ?? tempC - 5));
    const highF = celsiusToFahrenheit(highC);
    const lowF = celsiusToFahrenheit(lowC);

    const isDay = current.is_day !== undefined ? Boolean(current.is_day) : true;
    const code = Number(current.weather_code ?? 1);
    const cond = getWeatherConditionInfo(code, isDay);

    const humidity = Math.round(Number(current.relative_humidity_2m ?? 48));
    const windKmh = Math.round(Number(current.wind_speed_10m ?? 11));
    const windMph = Math.round(windKmh * 0.621371);

    const snapshot: WeatherSnapshot = {
      tempF,
      tempC,
      feelsLikeF,
      feelsLikeC,
      condition: cond.title,
      iconName: cond.iconName,
      highF,
      lowF,
      highC,
      lowC,
      humidity,
      windMph,
      windKmh,
      city: loc.city,
      isDay,
      lastUpdated: now,
    };

    saveCachedWeather(snapshot);
    return snapshot;
  } catch {
    return cached || { ...DEFAULT_FALLBACK_WEATHER, city: loc.city, condition: 'Offline', lastUpdated: now };
  }
}
