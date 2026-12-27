import React, { useEffect, useMemo, useState } from 'react';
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
import { formatIosClock } from '../utils/masterCanvas';
import {
  DEFAULT_FALLBACK_WEATHER,
  fetchLiveWeather,
  loadCachedWeather,
  loadSavedWeatherUnit,
  saveWeatherUnit,
  type WeatherIconKind,
  type WeatherSnapshot,
  type WeatherUnit,
} from '../utils/weatherService';

export interface AnalogClockFaceProps {
  date: Date;
  skin: ConstellationThemeSkin;
  /** Viewport width in CSS pixels for dynamic full-window digital clock sizing. */
  width?: number;
  /** Viewport height in CSS pixels for dynamic full-window digital clock sizing. */
  height?: number;
  /** Overall opacity for background digits (0-1); defaults to 0.34. */
  opacity?: number;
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
 * Features prominent uppercase Date complication, frosted Apple Weather complication
 * (real-time Open-Meteo with condition glyph, temperature, H/L range, and °F/°C toggle),
 * and dynamically resized full-window digital clock numerals.
 */
export function AnalogClockFace({
  date,
  skin,
  width = 1440,
  height = 900,
  opacity = 0.34,
}: AnalogClockFaceProps) {
  const formatted = useMemo(() => formatIosClock(date, '24h'), [date]);

  const [weather, setWeather] = useState<WeatherSnapshot>(
    () => loadCachedWeather() || DEFAULT_FALLBACK_WEATHER,
  );
  const [unit, setUnit] = useState<WeatherUnit>(() => loadSavedWeatherUnit());

  useEffect(() => {
    let isMounted = true;
    const updateWeather = () => {
      void fetchLiveWeather().then((live) => {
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
      const fontSize = Math.round(Math.min(safeW * 0.64, safeH * 0.34));
      return {
        stacked: true,
        fontSize,
      };
    }
    const fontSizeByWidth = (safeW * 0.88) / 2.68;
    const fontSizeByHeight = safeH * 0.62;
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

  const weatherTooltip = `${weather.city}: ${weather.condition}, ${tempDisplay}. Feels like ${feelsLikeDisplay}. ${highDisplay}, ${lowDisplay}. Humidity ${weather.humidity}%, Wind ${windDisplay}. Click to toggle °F / °C.`;

  return (
    <div
      aria-label={`Current time ${formatted.hours}:${formatted.minutes}, ${formatted.dateLabel}, ${weather.condition} ${tempDisplay}`}
      data-testid="master-analog-clock"
      data-clock-skin={skin.skinId}
      className="pointer-events-none fixed inset-0 z-[7] flex flex-col items-center justify-center overflow-hidden select-none font-sans px-4"
    >
      {/* Apple-Aesthetic Top Complications Slot (Date + Weather) */}
      <div
        data-testid="master-complications"
        className="pointer-events-auto z-10 flex flex-col items-center justify-center gap-1.5 sm:gap-2 text-center transition-all duration-300 mb-2 sm:mb-4 max-w-full"
        style={{ opacity: 0.92 }}
      >
        {/* Apple Lockscreen Date Header */}
        <div
          data-testid="master-date-complication"
          className="font-sans text-xs sm:text-sm font-semibold uppercase tracking-[0.18em] text-white/85"
          style={{
            textShadow: '0 2px 14px rgba(0,0,0,0.85), 0 0 20px rgba(0,0,0,0.6)',
          }}
        >
          {formatted.fullDateLabel}
        </div>

        {/* Borderless Floating Apple Weather Complication (matching notifications section) */}
        <button
          type="button"
          data-testid="master-weather-complication"
          onClick={handleToggleUnit}
          onPointerDown={(e) => e.stopPropagation()}
          title={weatherTooltip}
          aria-label={`Weather in ${weather.city}: ${weather.condition}, ${tempDisplay}. Click to switch temperature units.`}
          className="group inline-flex items-center gap-2 sm:gap-2.5 px-2 py-0.5 rounded-sm border-0 bg-transparent hover:opacity-100 transition-opacity cursor-pointer max-w-full overflow-hidden select-none"
          style={{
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
        </button>
      </div>

      {/* Full-Window Digital Clock Numerals (Theme Font Body, Subtle Backdrop) */}
      <div
        data-testid="master-digital-clock"
        aria-hidden="true"
        className="flex items-center justify-center overflow-hidden transition-all duration-300"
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
            className="flex flex-col items-center justify-center leading-[0.84]"
            style={{
              fontSize: `${digitalLayout.fontSize}px`,
            }}
          >
            <span>{formatted.hours}</span>
            <span style={{ opacity: 0.78 }}>{formatted.minutes}</span>
          </div>
        ) : (
          <div
            className="flex items-center justify-center whitespace-nowrap leading-[0.82]"
            style={{
              fontSize: `${digitalLayout.fontSize}px`,
            }}
          >
            <span>{formatted.hours}</span>
            <span
              className="mx-[0.04em]"
              style={{
                opacity: 0.55,
                color: dialPrimary,
              }}
            >
              :
            </span>
            <span>{formatted.minutes}</span>
          </div>
        )}
      </div>
    </div>
  );
}
