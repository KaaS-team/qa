/** Finds the preview deployment URL for a pull request. Pure: callers pass API payloads. */
import { asArray, asRecord, asString } from './http.ts';

export type PreviewSource = 'deployment-status' | 'vercel-comment' | 'netlify-comment';

export interface PreviewUrl {
  url: string;
  source: PreviewSource;
}

const HOST_OK = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;

/** GitHub deployment statuses, newest first. The first `success` with an environment_url wins. */
export function previewFromDeploymentStatuses(statuses: unknown): PreviewUrl | undefined {
  for (const raw of asArray(statuses)) {
    const s = asRecord(raw);
    if (asString(s.state) !== 'success') continue;
    const url = asString(s.environment_url) || asString(s.target_url);
    if (HOST_OK.test(url)) return { url: trimUrl(url), source: 'deployment-status' };
  }
  return undefined;
}

/** Vercel and Netlify bot comments. Returns the last matching URL, so a redeploy beats an older one. */
export function previewFromComments(comments: unknown): PreviewUrl | undefined {
  let found: PreviewUrl | undefined;
  for (const raw of asArray(comments)) {
    const c = asRecord(raw);
    const login = asString(asRecord(c.user).login).toLowerCase();
    const body = asString(c.body);
    if (login.startsWith('vercel')) {
      const m = body.match(/\[Visit Preview\]\((https:\/\/[^)\s]+)\)/i) ?? body.match(/(https:\/\/[a-z0-9-]+\.vercel\.app\S*)/i);
      if (m?.[1] && HOST_OK.test(m[1])) found = { url: trimUrl(m[1]), source: 'vercel-comment' };
    } else if (login.startsWith('netlify')) {
      const m = body.match(/(https:\/\/deploy-preview-\d+--[a-z0-9-]+\.netlify\.app\S*)/i) ?? body.match(/(https:\/\/[a-z0-9-]+\.netlify\.app\S*)/i);
      if (m?.[1] && HOST_OK.test(m[1])) found = { url: trimUrl(m[1]), source: 'netlify-comment' };
    }
  }
  return found;
}

/** Deployment statuses first, then bot comments. */
export function detectPreviewUrl(input: { statuses?: unknown; comments?: unknown }): PreviewUrl | undefined {
  return previewFromDeploymentStatuses(input.statuses) ?? previewFromComments(input.comments);
}

function trimUrl(url: string): string {
  return url.replace(/[).,>\]]+$/, '');
}
