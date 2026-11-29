export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export type ApiHealth =
  { reachable: true; status: string; checks: Record<string, 'up' | 'down'> } | { reachable: false };

/** Server-side readiness probe used by the status panel. */
export async function getApiHealth(): Promise<ApiHealth> {
  try {
    const res = await fetch(`${API_URL}/health/ready`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    const body = (await res.json()) as { status: string; checks: Record<string, 'up' | 'down'> };
    return { reachable: true, ...body };
  } catch {
    return { reachable: false };
  }
}
