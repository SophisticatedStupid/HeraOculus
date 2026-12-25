import React from 'react';
import { Element, ELEMENTS, Station } from '../../services/climate/stations';
import type { Place } from '../ClimateLab/shared';
import { Choice } from '../ui/controls';

export const GHCN_REFERENCE = 'GHCN-Daily: Menne et al. (2012), J. Atmos. Oceanic Technol. 29, 897-910, doi:10.1175/JTECH-D-11-00103.1.';
export const IMERG_REFERENCE = 'GPM IMERG: Huffman et al. (2023), NASA GES DISC, doi:10.5067/GPM/IMERG/3B-MONTH/07.';
const stationLabel = (s: Station) => `${s.name}, ${Math.round(s.distance)} km away${s.elevation === null ? '' : `, ${s.elevation} m high`}`;
export const ELEMENT_CHOICES = (Object.keys(ELEMENTS) as Element[]).map((v) => ({ value: v, label: ELEMENTS[v].name }));

export interface PanelProps { place: Place; stations: Station[] | null; stationError: string | null }

export const StationChoice: React.FC<{ stations: Station[] | null; error: string | null; value: string; onChange: (id: string) => void; optional?: boolean }> = ({ stations, error, value, onChange, optional }) => (
  <Choice
    label="Weather station"
    value={value}
    onChange={onChange}
    options={[
      ...(stations?.length ? [] : [{ value: '', label: error ? 'Not available' : stations ? 'No long record within 300 km' : 'Looking for stations...' }]),
      ...(optional && stations?.length ? [{ value: 'none', label: 'No station' }] : []),
      ...(stations ?? []).map((s) => ({ value: s.id, label: stationLabel(s) })),
    ]}
    help={error ?? 'With 25 years or more of data, nearest first.'}
  />
);
