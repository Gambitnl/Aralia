/**
 * This file exposes the live directory-scanning HTTP endpoints for the Dev Hub
 * Repo & Asset Visualizer page.
 *
 * Why it exists: browser pages cannot list arbitrary directories on the Aralia
 * or Wildkin checkouts without forcing the user through a manual folder picker
 * on every reload. These two GET endpoints provide approved repo presets and
 * live server-side file/byte inventories while rejecting any path outside those
 * two workspaces.
 *
 * Called by: scripts/vite-plugins/devHubApiManager.ts
 * Depends on: scripts/vite-plugins/devhub/assetLensScanner.ts
 */

import {
  AssetLensPathError,
  listAssetLensRoots,
  scanAssetLensDirectory,
} from './assetLensScanner.ts';
import type { DevHubRouteContext } from './routeContext';

// ============================================================================
// Route Dispatcher
// ============================================================================
// Handles:
// - GET /api/dev/asset-lens/roots  -> available repo roots, presets, subdirs
// - GET /api/dev/asset-lens/scan   -> live file/bucket scan for a scoped path
// ============================================================================

export async function handleAssetLensRoutes(ctx: DevHubRouteContext): Promise<boolean> {
  const { req, json, parsedUrl, urlPath } = ctx;
  const method = req.method || 'GET';

  if (urlPath === '/api/dev/asset-lens/roots') {
    if (method !== 'GET') {
      json({ error: 'Method not allowed; expected GET.' }, 405);
      return true;
    }
    try {
      const payload = await listAssetLensRoots();
      json(payload, 200);
    } catch (error) {
      json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
    return true;
  }

  if (urlPath === '/api/dev/asset-lens/scan') {
    if (method !== 'GET') {
      json({ error: 'Method not allowed; expected GET.' }, 405);
      return true;
    }

    const root = parsedUrl.searchParams.get('root') || 'wildkin';
    const subpath = parsedUrl.searchParams.get('subpath') || '';
    const mode = parsedUrl.searchParams.get('mode') || 'auto';
    const includeBuild = parsedUrl.searchParams.get('includeBuild') === '1';
    const force = parsedUrl.searchParams.get('force') === '1';
    const usage = parsedUrl.searchParams.get('usage') !== '0';

    try {
      const result = await scanAssetLensDirectory({
        root,
        subpath,
        mode,
        includeBuild,
        force,
        usage,
      });
      json(result, 200);
    } catch (error) {
      if (error instanceof AssetLensPathError) {
        json(
          {
            error: error.message,
            ...(error.suggestedRoot ? { suggestedRoot: error.suggestedRoot, suggestedSubpath: error.suggestedSubpath } : {}),
          },
          error.statusCode,
        );
      } else {
        json({ error: error instanceof Error ? error.message : String(error) }, 500);
      }
    }
    return true;
  }

  return false;
}
