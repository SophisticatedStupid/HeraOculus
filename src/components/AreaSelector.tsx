import React, { useEffect, useState } from 'react';
import { Crosshair, Download, Loader2, Map as MapIcon, Upload } from 'lucide-react';
import { COUNTRY_SHAPEFILE_URL, Country, loadCountries } from '../services/countries';
import { AREA_LAYERS, AreaLayer, loadRegionIndex } from '../services/areas';
import { readBoundaryFile } from '../services/boundaryFile';
import type { Explorer } from '../hooks/useExplorer';

const MODES = [
  { key: 'pixel', label: 'Single pixel', icon: Crosshair },
  { key: 'country', label: 'Whole area', icon: MapIcon },
] as const;

const CONTINENTS = [
  { id: 'af', name: 'Africa' }, { id: 'ar', name: 'Arctic North America' }, { id: 'as', name: 'South and East Asia' },
  { id: 'au', name: 'Australia and Southeast Asia' }, { id: 'eu', name: 'Europe and Middle East' }, { id: 'gr', name: 'Greenland' },
  { id: 'na', name: 'North America' }, { id: 'sa', name: 'South America' }, { id: 'si', name: 'Siberia' },
];

const SELECT = 'min-w-0 max-w-full flex-1 rounded-xl border border-ink-700 bg-ink-950 px-2.5 py-2 text-xs text-silver-100';

/** Chooses between one grid pixel and the average over a country, state, district, basin or uploaded outline. */
export const AreaSelector: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const { areaMode: mode, areaLayer: layer, areaWithin: within, areaSet, areaError, region } = explorer;
  const [parents, setParents] = useState<Country[]>([]);
  const [isReading, setIsReading] = useState(false);
  const needsCountry = layer === 'admin1' || layer === 'admin2';

  useEffect(() => {
    if (mode !== 'country' || !needsCountry) return;
    let stale = false;
    Promise.all([loadRegionIndex(), loadCountries()])
      .then(([index, countries]) => !stale && setParents(countries.filter((c) => index[layer]?.[c.id])))
      .catch((err) => !stale && explorer.setAreaError(err instanceof Error ? err.message : String(err)));
    return () => { stale = true; };
  }, [mode, layer, needsCountry]);

  const changeLayer = (next: AreaLayer) => {
    // Going from a country to its states keeps the country.
    const current = region.country?.id.split('.')[0];
    const keep = (next === 'admin1' || next === 'admin2') && current && !['basin', 'upload'].includes(current) ? current : undefined;
    void explorer.openLayer(next, keep);
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setIsReading(true);
    explorer.setAreaError(null);
    try {
      explorer.showUploadedAreas(await readBoundaryFile(file), file.name);
    } catch (err) {
      explorer.setAreaError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsReading(false);
    }
  };

  const waitsForParent = (needsCountry || layer === 'basin') && !within;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Area to analyse" className="flex rounded-xl border border-ink-700 bg-ink-900 p-1">
          {MODES.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => mode !== key && void explorer.changeAreaMode(key)}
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
          <select aria-label="Kind of area" value={layer} onChange={(e) => changeLayer(e.target.value as AreaLayer)} className={SELECT}>
            {AREA_LAYERS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        )}
      </div>

      {mode === 'country' && (
        <div className="flex flex-wrap items-center gap-2">
          {needsCountry && (
            <select aria-label="Country" value={within ?? ''} onChange={(e) => void explorer.openLayer(layer, e.target.value)} className={SELECT}>
              <option value="" disabled>Choose a country…</option>
              {parents.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {layer === 'basin' && (
            <select aria-label="Part of the world" value={within ?? ''} onChange={(e) => void explorer.openLayer(layer, e.target.value)} className={SELECT}>
              <option value="" disabled>Choose a part of the world…</option>
              {CONTINENTS.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {layer === 'upload' && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-ink-700 bg-ink-900 px-3 py-2 text-xs font-semibold text-silver-100 hover:bg-ink-800 focus-within:outline-2 focus-within:outline-gold-400">
              {isReading ? <Loader2 className="h-4 w-4 animate-spin text-gold-400" aria-hidden /> : <Upload className="h-4 w-4 text-gold-400" aria-hidden />}
              Choose a zipped shapefile or GeoJSON
              <input type="file" accept=".zip,.geojson,.json" className="sr-only" onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
          {!waitsForParent && (layer !== 'upload' || areaSet) && (
            <select
              aria-label="Area"
              value={areaSet?.areas.some((a) => a.id === region.country?.id) ? region.country?.id : ''}
              disabled={!areaSet}
              onChange={(e) => {
                const area = areaSet?.areas.find((c) => c.id === e.target.value);
                if (area) explorer.selectArea(area);
              }}
              className={SELECT}
            >
              <option value="" disabled>{areaSet ? 'Choose an area…' : areaError ? 'Not available' : 'Loading areas…'}</option>
              {areaSet?.areas.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
        </div>
      )}

      {mode === 'country' && areaError && <p role="alert" className="text-xs text-red-200">{areaError}</p>}
      {mode === 'country' && layer === 'upload' && (
        <p className="text-xs leading-relaxed text-silver-500">
          The file is read in your browser and never sent anywhere. A zip needs its .prj file unless the coordinates are already in degrees (WGS 84).
        </p>
      )}
      {mode === 'country' && layer !== 'upload' && (
        <p className="text-xs leading-relaxed text-silver-500">
          {areaSet ? `Boundaries: ${areaSet.source}. ${areaSet.licence}. ` : ''}
          Not a statement on any dispute.
          {(layer === 'admin1' || layer === 'admin2') && ' The climate grid is about 50 km wide, so an area smaller than that shows the value of the cell(s) around it.'}{' '}
          {layer === 'country' && (
            <a href={COUNTRY_SHAPEFILE_URL} download className="inline-flex items-center gap-1 text-gold-400 underline underline-offset-2 hover:text-silver-300">
              <Download className="h-3 w-3" aria-hidden />
              Download the shapefile
            </a>
          )}
        </p>
      )}
    </div>
  );
};
