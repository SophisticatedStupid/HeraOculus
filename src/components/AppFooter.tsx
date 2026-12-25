import React from 'react';
import { Globe2 } from 'lucide-react';

export const AppFooter: React.FC<{ onExport: () => void }> = ({ onExport }) => (
  <footer className="mt-12 bg-ink-900 border-t border-ink-700 py-8 px-4 text-xs text-silver-500">
    <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left">
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <div className="flex items-center space-x-1.5 font-semibold">
          <Globe2 className="w-4 h-4 text-gold-400" aria-hidden />
          <span>
            <span className="text-silver-100">HERA</span><span className="text-gold-400">OCULUS</span>
          </span>
        </div>
        <span aria-hidden>•</span>
        <span>HeraOculus</span>
        <span aria-hidden>•</span>
        <span className="text-silver-300">Advanced Earth Science & Software</span>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
        <span>Data: NASA POWER, MODIS, VIIRS, AIRS, GPM, MERRA-2, GLDAS</span>
        <span aria-hidden>•</span>
        <button
          type="button"
          onClick={onExport}
          className="text-gold-400 hover:text-silver-300 underline underline-offset-2"
        >
          Export dossier
        </button>
      </div>
    </div>
  </footer>
);

export default AppFooter;
