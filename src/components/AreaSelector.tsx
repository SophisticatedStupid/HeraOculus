import React from 'react';
import { Crosshair, Download, Map as MapIcon } from 'lucide-react';
import { COUNTRY_SHAPEFILE_URL, Country } from '../services/countries';

export type AreaMode = 'pixel' | 'country';

interface AreaSelectorProps {
  mode: AreaMode;
  onModeChange: (mode: AreaMode) => void;
  countries: Country[] | null;
  countriesError: string | null;
  selectedCountryId?: string;
  onSelectCountry: (country: Country) => void;
}

const MODES = [
  { key: 'pixel', label: 'Single pixel', icon: Crosshair },
  { key: 'country', label: 'Whole country', icon: MapIcon },
] as const;

/** Chooses between one grid pixel and the average over a whole country. */
export const AreaSelector: React.FC<AreaSelectorProps> = ({
  mode,
  onModeChange,
  countries,
  countriesError,
  selectedCountryId,
  onSelectCountry,
}) => (
  <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Area to analyse" className="flex rounded-xl border border-ink-700 bg-ink-900 p-1">
        {MODES.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => mode !== key && onModeChange(key)}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              mode === key ? 'bg-gold-400 font-semibold text-ink-950' : 'text-silver-300 hover:text-silver-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      {mode === 'country' && (
        <select
          aria-label="Country"
          value={selectedCountryId ?? ''}
          disabled={!countries}
          onChange={(e) => {
            const country = countries?.find((c) => c.id === e.target.value);
            if (country) onSelectCountry(country);
          }}
          className="min-w-0 max-w-full flex-1 rounded-xl border border-ink-700 bg-ink-950 px-2.5 py-2 text-xs text-silver-100"
        >
          <option value="" disabled>
            {countries ? 'Choose a country…' : 'Loading countries…'}
          </option>
          {countries?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
    </div>

    {mode === 'country' && countriesError && (
      <p role="alert" className="text-xs text-red-200">
        Country boundaries could not be loaded: {countriesError}. Switch to single pixel and back to try again.
      </p>
    )}
    {mode === 'country' && (
      <p className="text-[11px] leading-relaxed text-silver-500">
        Boundaries: Natural Earth 1:50m, as controlled on the ground; not a statement on any dispute. Some countries
        include distant overseas parts.{' '}
        <a
          href={COUNTRY_SHAPEFILE_URL}
          download
          className="inline-flex items-center gap-1 text-gold-400 underline underline-offset-2 hover:text-silver-300"
        >
          <Download className="h-3 w-3" aria-hidden />
          Download the shapefile
        </a>
      </p>
    )}
  </div>
);
