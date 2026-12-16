import type { Session, LoginCredentials, ShellConfig } from './types.js';

let currentSession: Session | null = null;

export function createAuthModule(config: ShellConfig) {
  return {
    /**
     * Login to the self-system control backend
     */
    async login(credentials: LoginCredentials): Promise<Session> {
      const res = await fetch(`${config.controlUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Login failed' }));
        throw new Error(err.error || `Login failed: ${res.status}`);
      }

      const data = await res.json();
      currentSession = {
        token: data.token || data.sessionId || '',
        userId: data.userId,
        username: credentials.username,
      };

      return currentSession;
    },

    /**
     * Logout and clear session
     */
    async logout(): Promise<void> {
      try {
        await fetch(`${config.controlUrl}/api/auth/logout`, {
          method: 'POST',
        });
      } catch {
        // Best-effort logout
      }
      currentSession = null;
    },

    /**
     * Get current session (null if not logged in)
     */
    getSession(): Session | null {
      return currentSession;
    },

    /**
     * Restore session from persisted token
     */
    restoreSession(session: Session): void {
      currentSession = session;
    },

    /**
     * Check if user is authenticated
     */
    isAuthenticated(): boolean {
      return currentSession !== null;
    },
  };
}

export type AuthModule = ReturnType<typeof createAuthModule>;
