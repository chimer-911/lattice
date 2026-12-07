declare module '*_registry.mjs' {
  import type { SourceDefinition } from '../types/domain';
  export const SOURCE_DEFINITIONS: SourceDefinition[];
}

declare module '*_handlers.mjs' {
  export function handleCamProxy(req: unknown, res: unknown): Promise<void>;
  export function handleIntelProxy(req: unknown, res: unknown): Promise<void>;
  export function handleV1Api(req: unknown, res: unknown): Promise<void>;
  export function resetUpstreamCooldowns(): void;
  export function resetAllowedCamHostsCache(): void;
  export function isCameraTargetAllowed(targetUrl: URL): boolean;
  export function fetchJsonWithBackoff(
    url: string,
    opts?: { providerKey?: string; timeoutMs?: number; headers?: Record<string, string>; retries?: number },
  ): Promise<{ ok: boolean; status: number; rateLimited: boolean; degraded: boolean; reason: string | null; data: unknown }>;
}
