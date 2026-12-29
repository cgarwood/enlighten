/**
 * A read-only probe for a real account: prints what Planning Center answers about a service type's
 * current plan and Services Live. It only ever sends GET.
 *
 *   $env:PCO_CLIENT_ID = '...'; $env:PCO_SECRET = '...'
 *   node drivers/planning-center/test/probe.ts [service type id] [plan id] [--raw]
 *
 * Without ids it lists the service types, or a type's plans. `--raw` prints whole answers, which
 * hold people's names: don't paste them anywhere public.
 */
import { parseArgs } from 'node:util';
import { PlanningCenterApi, type Query } from '../src/api.ts';
import { parseItems, parseLive, parsePlans } from '../src/plan.ts';

const { values, positionals } = parseArgs({
  options: { raw: { type: 'boolean', default: false } },
  allowPositionals: true,
});
const { PCO_CLIENT_ID: applicationId, PCO_SECRET: secret } = process.env;
if (!applicationId || !secret) {
  console.error('Set PCO_CLIENT_ID and PCO_SECRET first (a Personal Access Token’s two parts).');
  process.exit(2);
}
const api = new PlanningCenterApi({
  baseUrl: 'https://api.planningcenteronline.com/services/v2',
  applicationId,
  secret,
  timeoutMs: 10_000,
});

async function read(path: string, query: Query = {}) {
  const started = Date.now();
  const doc = await api.get(path, query);
  console.log(`\nGET ${path}  (${Date.now() - started} ms)`);
  if (values.raw) console.log(JSON.stringify(doc, null, 2));
  return doc;
}

const [type, plan] = positionals;
const me = await read('/me');
console.log(`token belongs to person ${me.data[0]?.id}`);
if (!type) {
  for (const t of (await read('/service_types', { per_page: 100 })).data) {
    console.log(`${t.id}  ${String(t.attributes.name)}`);
  }
} else if (!plan) {
  const after = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const plans = await read(`/service_types/${type}/plans`, {
    filter: 'after',
    after,
    order: 'sort_date',
    include: 'plan_times',
  });
  console.table(parsePlans(plans));
} else {
  const path = `/service_types/${type}/plans/${plan}`;
  const items = await read(`${path}/items`, { include: 'item_notes,item_times', per_page: 100 });
  console.dir(parseItems(items), { depth: null });
  const live = await read(`${path}/live`, { include: 'items,current_item_time,controller' });
  console.log('links', live.data[0]?.links, 'attributes', live.data[0]?.attributes);
  console.dir(parseLive(live), { depth: null });
}
