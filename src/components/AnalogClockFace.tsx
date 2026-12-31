import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
} from 'lucide-react';
import type { ConstellationThemeSkin } from '../utils/constellationThemes';
import { formatIosClock, type CanvasPoint } from '../utils/masterCanvas';
import {
  DEFAULT_FALLBACK_WEATHER,
  fetchLiveWeather,
  loadCachedWeather,
  loadSavedWeatherUnit,
  resolveActiveLocation,
  saveWeatherUnit,
  type WeatherIconKind,
  type WeatherSnapshot,
  type WeatherUnit,
} from '../utils/weatherService';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';

export interface AnalogClockFaceProps {
  date: Date;
  skin: ConstellationThemeSkin;
  /** Viewport width in CSS pixels for dynamic full-window digital clock sizing. */
  width?: number;
  /** Viewport height in CSS pixels for dynamic full-window digital clock sizing. */
  height?: number;
  /** Overall opacity for background digits (0-1); defaults to 0.34. */
  opacity?: number;
  /** Signed translation offset for the Date widget. */
  dateOffset?: CanvasPoint;
  /** Signed translation offset for the Weather widget. */
  weatherOffset?: CanvasPoint;
  /** When true, moving widgets is locked. */
  widgetsLocked?: boolean;
  /** Callback to start dragging the Date or Weather widget. */
  onStartWidgetDrag?: (widget: 'date' | 'weather', e: React.PointerEvent) => void;
}

function WeatherIconGlyph({ icon, className = 'w-4 h-4 shrink-0' }: { icon: WeatherIconKind; className?: string }) {
  switch (icon) {
    case 'sun':
      return <Sun className={`${className} text-amber-300`} aria-hidden="true" />;
    case 'moon':
      return <Moon className={`${className} text-sky-200`} aria-hidden="true" />;
    case 'cloud-sun':
      return <CloudSun className={`${className} text-amber-200`} aria-hidden="true" />;
    case 'cloud-moon':
      return <CloudMoon className={`${className} text-indigo-200`} aria-hidden="true" />;
    case 'cloud':
      return <Cloud className={`${className} text-slate-300`} aria-hidden="true" />;
    case 'cloud-fog':
      return <CloudFog className={`${className} text-zinc-300`} aria-hidden="true" />;
    case 'cloud-drizzle':
      return <CloudDrizzle className={`${className} text-sky-200`} aria-hidden="true" />;
    case 'cloud-rain':
      return <CloudRain className={`${className} text-sky-300`} aria-hidden="true" />;
    case 'cloud-snow':
      return <CloudSnow className={`${className} text-white`} aria-hidden="true" />;
    case 'cloud-lightning':
      return <CloudLightning className={`${className} text-amber-300`} aria-hidden="true" />;
    default:
      return <CloudSun className={`${className} text-amber-200`} aria-hidden="true" />;
  }
}

/**
 * Apple-aesthetic Watch Face & Lock Screen screensaver:
 * Features movable uppercase Date complication, movable frosted Apple Weather complication
 * (real-time Open-Meteo with condition glyph, temperature, H/L range, and °F/°C toggle),
 * and dynamically resized full-window digital clock numerals with generous glyph headroom.
 */
export function AnalogClockFace({
  date,
  skin,
  width = 1440,
  height = 900,
  opacity = 0.34,
  dateOffset = { x: 0, y: 0 },
  weatherOffset = { x: 0, y: 0 },
  widgetsLocked = false,
  onStartWidgetDrag,
}: AnalogClockFaceProps) {
  const formatted = useMemo(() => formatIosClock(date, '24h'), [date]);

  const [weather, setWeather] = useState<WeatherSnapshot>(() => {
    const activeLoc = resolveActiveLocation();
    return (
      loadCachedWeather(activeLoc.city) || {
        ...DEFAULT_FALLBACK_WEATHER,
        city: activeLoc.city,
        condition: 'Loading…',
      }
    );
  });
  const [unit, setUnit] = useState<WeatherUnit>(() => loadSavedWeatherUnit());
  const weatherPointerDownRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let isMounted = true;
    const updateWeather = () => {
      const activeLoc = resolveActiveLocation();
      const matchedCache = loadCachedWeather(activeLoc.city);
      if (isMounted) {
        setWeather((prev) => {
          if (matchedCache) return matchedCache;
          if (prev.city.toLowerCase() === activeLoc.city.toLowerCase()) return prev;
          return {
            ...DEFAULT_FALLBACK_WEATHER,
            city: activeLoc.city,
            condition: 'Updating…',
          };
        });
      }
      void fetchLiveWeather(activeLoc).then((live) => {
        if (isMounted) setWeather(live);
      });
    };

    updateWeather();

    const handleCityChanged = () => {
      updateWeather();
    };

    const handleUnitChanged = (e: Event) => {
      const customEvent = e as CustomEvent<WeatherUnit>;
      if (customEvent.detail === 'F' || customEvent.detail === 'C') {
        setUnit(customEvent.detail);
      } else {
        setUnit(loadSavedWeatherUnit());
      }
    };

    window.addEventListener('atax:weather-city-changed', handleCityChanged);
    window.addEventListener('atax:weather-unit-changed', handleUnitChanged);

    const interval = window.setInterval(updateWeather, 10 * 60 * 1000);

    return () => {
      isMounted = false;
      window.removeEventListener('atax:weather-city-changed', handleCityChanged);
      window.removeEventListener('atax:weather-unit-changed', handleUnitChanged);
      window.clearInterval(interval);
    };
  }, []);

  const handleToggleUnit = (e: React.MouseEvent) => {
    e.stopPropagation();
    const start = weatherPointerDownRef.current;
    weatherPointerDownRef.current = null;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) {
      return;
    }
    setUnit((prev) => {
      const next: WeatherUnit = prev === 'F' ? 'C' : 'F';
      saveWeatherUnit(next);
      return next;
    });
  };

  const dialPrimary = skin.primary.stroke;
  const dialAccent = skin.ambientStarColor;

  const safeW = Math.max(280, width);
  const safeH = Math.max(280, height);
  const isPortrait = safeH > safeW * 0.92;

  const digitalLayout = useMemo(() => {
    if (isPortrait) {
      const fontSize = Math.round(Math.min(safeW * 0.60, safeH * 0.28));
      return {
        stacked: true,
        fontSize,
      };
    }
    const fontSizeByWidth = (safeW * 0.86) / 2.75;
    const fontSizeByHeight = safeH * 0.56;
    const fontSize = Math.round(Math.min(fontSizeByWidth, fontSizeByHeight));
    return {
      stacked: false,
      fontSize,
    };
  }, [isPortrait, safeW, safeH]);

  const tempDisplay = unit === 'F' ? `${weather.tempF}°` : `${weather.tempC}°`;
  const highDisplay = unit === 'F' ? `H: ${weather.highF}°` : `H: ${weather.highC}°`;
  const lowDisplay = unit === 'F' ? `L: ${weather.lowF}°` : `L: ${weather.lowC}°`;
  const feelsLikeDisplay = unit === 'F' ? `${weather.feelsLikeF}°` : `${weather.feelsLikeC}°`;
  const windDisplay = unit === 'F' ? `${weather.windMph} mph` : `${weather.windKmh} km/h`;

  const weatherTooltip = widgetsLocked
    ? `${weather.city}: ${weather.condition}, ${tempDisplay}. Feels like ${feelsLikeDisplay}. ${highDisplay}, ${lowDisplay}. Humidity ${weather.humidity}%, Wind ${windDisplay}. Click to toggle °F / °C.`
    : `${weather.city}: ${weather.condition}, ${tempDisplay}. Feels like ${feelsLikeDisplay}. ${highDisplay}, ${lowDisplay}. Humidity ${weather.humidity}%, Wind ${windDisplay}. Click to toggle °F / °C or drag to reposition.`;

  const dateDragCursor = widgetsLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing';
  const weatherDragCursor = widgetsLocked ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing';

  return (
    <div
      aria-label={`Current time ${formatted.hours}:${formatted.minutes}, ${formatted.dateLabel}, ${weather.condition} ${tempDisplay}`}
      data-testid="master-analog-clock"
      data-clock-skin={skin.skinId}
      className="pointer-events-none fixed inset-0 z-[7] flex flex-col items-center justify-center overflow-visible select-none font-sans px-4"
    >
      {/* Apple-Aesthetic Top Complications Slot (Movable Date + Weather widgets) */}
      <div
        data-testid="master-complications"
        className="pointer-events-none z-10 flex flex-col items-center justify-center gap-1.5 sm:gap-2 text-center mb-2 sm:mb-4 max-w-full"
        style={{ opacity: 0.92 }}
      >
        {/* Movable Apple Lockscreen Date Widget */}
        <BaseTransparentWidget
          variant="seamless"
          data-testid="master-date-complication"
          data-master-ui="true"
          title={widgetsLocked ? 'Date widget (locked)' : 'Drag to move Date widget'}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (!widgetsLocked) {
              onStartWidgetDrag?.('date', e);
            }
          }}
          className={`pointer-events-auto px-2 py-0.5 rounded-sm font-sans text-xs sm:text-sm font-semibold uppercase tracking-[0.18em] text-white/85 select-none ${dateDragCursor}`}
          style={{
            transform: `translate3d(${dateOffset.x}px, ${dateOffset.y}px, 0)`,
            transition: 'opacity 200ms ease',
            textShadow: '0 2px 14px rgba(0,0,0,0.85), 0 0 20px rgba(0,0,0,0.6)',
          }}
        >
          {formatted.fullDateLabel}
        </BaseTransparentWidget>

        {/* Movable Borderless Floating Apple Weather Widget */}
        <BaseTransparentWidget
          as="button"
          variant="seamless"
          data-testid="master-weather-complication"
          data-master-ui="true"
          onClick={handleToggleUnit}
          onPointerDown={(e) => {
            e.stopPropagation();
            weatherPointerDownRef.current = { x: e.clientX, y: e.clientY };
            if (!widgetsLocked) {
              onStartWidgetDrag?.('weather', e);
            }
          }}
          title={weatherTooltip}
          aria-label={`Weather in ${weather.city}: ${weather.condition}, ${tempDisplay}. Click to switch temperature units.`}
          className={`pointer-events-auto group inline-flex items-center gap-2 sm:gap-2.5 px-2 py-0.5 rounded-sm hover:opacity-100 max-w-full overflow-hidden select-none ${weatherDragCursor}`}
          style={{
            transform: `translate3d(${weatherOffset.x}px, ${weatherOffset.y}px, 0)`,
            transition: 'opacity 200ms ease',
            textShadow: '0 2px 14px rgba(0,0,0,0.85), 0 0 20px rgba(0,0,0,0.6)',
          }}
        >
          <WeatherIconGlyph icon={weather.iconName} className="w-4 h-4 shrink-0 transition-transform group-hover:scale-110" />
          <span className="text-xs sm:text-sm font-semibold tabular-nums text-white">
            {tempDisplay}
          </span>
          <span className="text-xs font-normal text-white/90">
            {weather.condition}
          </span>
          <span className="text-white/35 font-light" aria-hidden="true">·</span>
          <span className="text-[11px] sm:text-xs font-normal tabular-nums text-white/70 whitespace-nowrap">
            {highDisplay} {lowDisplay}
          </span>
          {weather.city && (
            <>
              <span className="text-white/35 font-light hidden sm:inline" aria-hidden="true">·</span>
              <span className="text-[11px] sm:text-xs font-normal text-white/60 truncate max-w-[120px] hidden sm:inline">
                {weather.city}
              </span>
            </>
          )}
        </BaseTransparentWidget>
      </div>

      {/* Full-Window Digital Clock Numerals (Generous vertical space so 3/5/8 curves never clip) */}
      <div
        data-testid="master-digital-clock"
        aria-hidden="true"
        className="flex items-center justify-center overflow-visible transition-opacity duration-300"
        style={{
          opacity,
          color: dialAccent,
          fontFamily: 'var(--atax-theme-font-body)',
          fontVariantNumeric: 'tabular-nums',
          fontWeight: 200,
          letterSpacing: '-0.04em',
        }}
      >
        {digitalLayout.stacked ? (
          <div
            className="flex flex-col items-center justify-center leading-[1.08] py-[0.06em] px-[0.04em] overflow-visible"
            style={{
              fontSize: `${digitalLayout.fontSize}px`,
            }}
          >
            <span className="block overflow-visible">{formatted.hours}</span>
            <span className="block overflow-visible" style={{ opacity: 0.78 }}>{formatted.minutes}</span>
          </div>
        ) : (
          <div
            className="flex items-center justify-center whitespace-nowrap leading-[1.08] py-[0.06em] px-[0.04em] overflow-visible"
            style={{
              fontSize: `${digitalLayout.fontSize}px`,
            }}
          >
            <span className="inline-block overflow-visible">{formatted.hours}</span>
            <span
              className="inline-block mx-[0.04em] overflow-visible"
              style={{
                opacity: 0.55,
                color: dialPrimary,
              }}
            >
              :
            </span>
            <span className="inline-block overflow-visible">{formatted.minutes}</span>
          </div>
        )}
      </div>
    </div>
  );
}
