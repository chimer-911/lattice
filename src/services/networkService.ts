export interface DohReconResult {
  ips: string[];
  asnLabels: string[];
  txt: string[];
  mx: string[];
}

export function normalizeArxivHttpsUrl(raw?: string | null): string {
  if (!raw) return 'https://arxiv.org/';
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return 'https://arxiv.org/';
  return trimmed.replace(/^http:\/\//i, 'https://');
}
