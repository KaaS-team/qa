// The home page script: one call to /api/v1/insights/home, then task cards, the coverage trend and last night.
import { getJson } from '../../lib/api.ts';
import { renderHome, showEmpty } from './render.ts';
import { isEmptyHome, type HomeBody } from './view.ts';

void getJson<HomeBody>('insights/home').then((res) => {
  if (!res.ok) showEmpty(document, res.message);
  else if (isEmptyHome(res.data)) showEmpty(document);
  else renderHome(document, res.data);
});
