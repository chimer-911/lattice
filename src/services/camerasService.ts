import type { VerifiedCameraRecord } from '../types/domain';

export interface CameraFilterOptions {
  iso2?: string;
  category?: string;
  status?: string;
  query?: string;
}

export function filterVerifiedCameras(
  cams: VerifiedCameraRecord[],
  opts: CameraFilterOptions,
): VerifiedCameraRecord[] {
  const iso = (opts.iso2 || 'ALL').toUpperCase();
  const cat = opts.category || 'ALL';
  const st = opts.status || 'verified_working';
  const q = (opts.query || '').trim().toLowerCase();

  return cams.filter((c) => {
    if (iso !== 'ALL' && c.countryIso2 !== iso) return false;
    if (cat !== 'ALL' && c.category !== cat) return false;
    if (st === 'verified_working' && c.status !== 'verified_working') return false;
    if (st === 'unavailable' && c.status === 'verified_working') return false;
    if (q) {
      const hay = `${c.label} ${c.region} ${c.countryName} ${c.countryIso2} ${c.operator} ${c.purposeNote} ${c.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function buildCameraCoverageMessage(
  iso2: string,
  countryName: string,
  opts?: { hasNonWorkingInCountry?: boolean; query?: string },
): { title: string; body: string } {
  const cleanName = countryName || iso2 || 'this selection';
  if (opts?.query) {
    return {
      title: `No matching audited cameras for "${opts.query}"`,
      body: `No verified public agency feeds matched "${opts.query}"${iso2 !== 'ALL' ? ` inside ${cleanName}` : ''}. Clear the search filter or broaden the status filter to include temporarily unavailable feeds.`,
    };
  }
  if (opts?.hasNonWorkingInCountry) {
    return {
      title: `No currently working public feeds in ${cleanName} (${iso2})`,
      body: `Audited agency portals exist for ${cleanName}, but sampled endpoints returned temporary outages or access restrictions during verification. Switch Availability to inspect flagged entries or visit official portals directly.`,
    };
  }
  return {
    title: `No verified public feeds currently available for ${cleanName}${iso2 !== 'ALL' ? ` (${iso2})` : ''}`,
    body: `Public transport, weather, or civic camera operators in ${cleanName} do not currently publish documented, unauthenticated open feeds tracked by LATTICE. Unverified community channels and scraped YouTube streams are intentionally excluded so coverage remains truthful.`,
  };
}

export function formatCameraMediaSrc(
  cam: Pick<VerifiedCameraRecord, 'streamUrl' | 'corsPlayable' | 'accessMethod'>,
): string {
  if (cam.corsPlayable && cam.accessMethod === 'direct_https') {
    return cam.streamUrl;
  }
  return `/api/cam?url=${encodeURIComponent(cam.streamUrl)}`;
}
