import { escapeHtml, formatTabularNum } from '../core/format';
import { haversineKm } from '../core/geo';
import { solvePhotogrammetryGsd } from '../core/analytics';

export interface SavedInvestigationItem {
  label: string;
  lat: number;
  lon: number;
  savedAt: string;
  perspective: string;
  notes?: string;
}

const SAVED_VIEWS_KEY = 'lattice_saved_views';

export function saveInvestigationEntry(entry: SavedInvestigationItem): void {
  try {
    const existing = loadSavedInvestigations().filter((x) => x.label !== entry.label);
    existing.unshift(entry);
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(existing.slice(0, 30)));
  } catch {}
}

export function loadSavedInvestigations(): SavedInvestigationItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || '[]') as SavedInvestigationItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export class SavedWorkWorkspace {
  renderInto(
    container: HTMLElement,
    onReopenView: (item: SavedInvestigationItem) => void,
  ): void {
    const items = loadSavedInvestigations();

    container.innerHTML = `
      <div class="env-panel-wrap">
        <div class="env-header-row">
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:600;">Saved Investigations &amp; Field Tools</h2>
            <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-muted);">
              Local client-side storage preserves saved geographic viewpoints, perspective context, and notes across browser reloads.
            </p>
          </div>
        </div>

        ${
          items.length
            ? `
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
                ${items
                  .map(
                    (item, idx) => `
                      <div class="ev-card">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                          <div>
                            <div style="font-size:14px;font-weight:600;color:var(--text-primary);">${escapeHtml(item.label)}</div>
                            <div class="mono-meta tabular" style="font-size:11px;color:var(--text-muted);margin-top:2px;">
                              ${item.lat.toFixed(3)}°, ${item.lon.toFixed(3)}° &middot; Perspective: ${escapeHtml(item.perspective)} &middot; Saved ${escapeHtml(item.savedAt.replace('T', ' ').slice(0, 16))} UTC
                            </div>
                          </div>
                          <div style="display:flex;gap:6px;">
                            <button type="button" class="util-btn" data-saved-open="${idx}">Reopen on Globe</button>
                            <button type="button" class="util-btn" data-saved-del="${idx}">Remove</button>
                          </div>
                        </div>
                        <textarea
                          class="saved-note-box"
                          rows="2"
                          data-saved-note="${idx}"
                          placeholder="Add analyst annotation or uncertainty note..."
                        >${escapeHtml(item.notes || '')}</textarea>
                      </div>`,
                  )
                  .join('')}
              </div>`
            : `<div class="cmd-empty" style="margin-bottom:18px;">No saved investigations yet. Open any place or event inspector and select Save Investigation, or save a comparison.</div>`
        }

        <details class="tools-drawer">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--text-secondary);">
            Deterministic Technical Verification Calculators (Geodesic &amp; Optical GSD)
          </summary>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:12px;">
            <div class="ev-card">
              <div class="flat-label">Geodesic Surface Distance</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
                <input id="calcLat1" type="number" step="0.01" value="51.92" class="sources-search-inp" aria-label="Point 1 latitude" />
                <input id="calcLon1" type="number" step="0.01" value="4.48" class="sources-search-inp" aria-label="Point 1 longitude" />
                <input id="calcLat2" type="number" step="0.01" value="35.68" class="sources-search-inp" aria-label="Point 2 latitude" />
                <input id="calcLon2" type="number" step="0.01" value="139.75" class="sources-search-inp" aria-label="Point 2 longitude" />
              </div>
              <button type="button" class="util-btn" id="btnCalcDist">Compute km</button>
              <span class="mono-meta tabular" id="outCalcDist" style="margin-left:8px;color:var(--text-primary);"></span>
            </div>

            <div class="ev-card">
              <div class="flat-label">Nadir Optical GSD Estimator</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
                <input id="calcAltKm" type="number" value="5000" class="sources-search-inp" aria-label="Altitude meters" title="Altitude (m)" />
                <input id="calcFocalMm" type="number" value="100" class="sources-search-inp" aria-label="Focal length mm" title="Focal length (mm)" />
                <input id="calcPixUm" type="number" value="50" step="1" class="sources-search-inp" aria-label="Measured pixels" title="Measured pixels" />
              </div>
              <button type="button" class="util-btn" id="btnCalcGsd">Compute GSD</button>
              <span class="mono-meta tabular" id="outCalcGsd" style="margin-left:8px;color:var(--text-primary);"></span>
            </div>
          </div>
        </details>
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-saved-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = items[Number(btn.getAttribute('data-saved-open'))];
        if (item) onReopenView(item);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-saved-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-saved-del'));
        const next = items.filter((_, idx) => idx !== i);
        localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(next));
        this.renderInto(container, onReopenView);
      });
    });

    container.querySelectorAll<HTMLTextAreaElement>('[data-saved-note]').forEach((ta) => {
      ta.addEventListener('change', () => {
        const i = Number(ta.getAttribute('data-saved-note'));
        if (items[i]) {
          items[i].notes = ta.value;
          localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(items));
        }
      });
    });

    container.querySelector('#btnCalcDist')?.addEventListener('click', () => {
      const la1 = Number(container.querySelector<HTMLInputElement>('#calcLat1')?.value || 0);
      const lo1 = Number(container.querySelector<HTMLInputElement>('#calcLon1')?.value || 0);
      const la2 = Number(container.querySelector<HTMLInputElement>('#calcLat2')?.value || 0);
      const lo2 = Number(container.querySelector<HTMLInputElement>('#calcLon2')?.value || 0);
      const out = container.querySelector('#outCalcDist');
      if (out) out.textContent = `${formatTabularNum(haversineKm(la1, lo1, la2, lo2), 1)} km`;
    });

    container.querySelector('#btnCalcGsd')?.addEventListener('click', () => {
      const altM = Number(container.querySelector<HTMLInputElement>('#calcAltKm')?.value || 5000);
      const focMm = Number(container.querySelector<HTMLInputElement>('#calcFocalMm')?.value || 100);
      const px = Number(container.querySelector<HTMLInputElement>('#calcPixUm')?.value || 50);
      const gsdRes = solvePhotogrammetryGsd({ altitudeM: altM, focalLengthMm: focMm, measuredPx: px });
      const out = container.querySelector('#outCalcGsd');
      if (out) out.textContent = `${gsdRes.gsdCm.toFixed(1)} cm/px (${gsdRes.targetSizeM.toFixed(1)} m)`;
    });
  }
}
