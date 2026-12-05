/**
 * What `./pwa` exports. Metro picks `pwa.web.ts` (service worker for the installed web app)
 * or `pwa.native.ts` (nothing to do on phones; also what Jest resolves); TypeScript reads this file.
 */
import type { AppUpdate } from './appUpdate';

/**
 * Registers the service worker (production web builds only), checks for new versions at
 * launch and when the app comes back to the foreground, switches to a waiting version at
 * launch, offers "Reload" when one arrives mid-session, and reports once that the app was
 * updated. Call it once, near the root.
 */
export declare function useAppUpdate(): AppUpdate;
