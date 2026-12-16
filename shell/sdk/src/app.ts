import type { PageInfo, ShellConfig, Session } from './types.js';

export function createAppModule(config: ShellConfig, getSession: () => Session | null) {
  let currentPath: string | null = null;

  return {
    /**
     * Fetch available pages/paths from the control backend
     */
    async listPaths(): Promise<PageInfo[]> {
      const session = getSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.token) {
        headers['Authorization'] = `Bearer ${session.token}`;
      }

      const res = await fetch(`${config.controlUrl}/api/pages`, {
        headers,
      });

      if (!res.ok) {
        throw new Error(`Failed to fetch pages: ${res.status}`);
      }

      const data = await res.json();
      const list = data.data || data.pages || data || [];
      const pages: PageInfo[] = (Array.isArray(list) ? list : []).map((p: any) => ({
        id: p.id,
        title: p.title || p.pwa_name || p.route_path,
        description: p.description,
        routePath: p.route_path,
        status: p.status,
        isFeatured: p.is_featured,
        pwaName: p.pwa_name,
        pwaIcon: p.pwa_icon,
        lastHeartbeat: p.last_heartbeat,
      }));

      return pages;
    },

    /**
     * Set the current active path (runtime memory only)
     */
    selectPath(path: string): void {
      currentPath = path.startsWith('/') ? path : `/${path}`;
    },

    /**
     * Get current selected path
     */
    getCurrentPath(): string | null {
      return currentPath;
    },

    /**
     * Clear selected path (back to picker)
     */
    clearPath(): void {
      currentPath = null;
    },

    /**
     * Build the full URL for a given path
     */
    buildAppUrl(path?: string): string {
      const p = path || currentPath;
      if (!p) throw new Error('No path selected');
      const base = config.appUrl.replace(/\/$/, '');
      const normalized = p.startsWith('/') ? p : `/${p}`;
      return `${base}${normalized}`;
    },

    /**
     * Reload the current app page
     */
    reload(): void {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
    },
  };
}

export type AppModule = ReturnType<typeof createAppModule>;
