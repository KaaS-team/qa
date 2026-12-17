// The insights page script: one call to /api/v1/insights, then coverage over time, time saved and flaky tests.
import { getJson } from '../../lib/api.ts';
import { renderInsights, showEmpty } from './render.ts';
import { isEmptyInsights, type InsightsBody } from './view.ts';

void getJson<InsightsBody>('insights').then((res) => {
  if (!res.ok) showEmpty(document, res.message);
  else if (isEmptyInsights(res.data)) showEmpty(document);
  else renderInsights(document, res.data);
});
