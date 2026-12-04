// Gatus and Healthchecks.io, read into the same monitors Uptime Kuma gives,
// so one Uptime widget and one alert rule cover all three.
// Gatus: GET /api/v1/endpoints/statuses, no key (https://github.com/TwiN/gatus).
// Healthchecks.io: GET /api/v3/checks/ with a read-only key
// (https://healthchecks.io/docs/api/), self-hosted or the hosted service.

import type { KumaMonitor, KumaState, UptimeKumaData } from '../../shared/types.ts';
import { config } from '../config.ts';
import { getJson } from '../http.ts';
import { type Adapter, SECOND } from './adapter.ts';

export interface GatusEndpoint {
  name?: string;
  group?: string;
  key?: string;
  results?: { success?: boolean; timestamp?: string; duration?: number; errors?: string[]; conditionResults?: { condition?: string; success?: boolean }[] }[];
}

/** Each endpoint's last result decides; its recent results are the beats. */
export function fromGatus(rows: GatusEndpoint[]): KumaMonitor[] {
  return rows.map((e) => {
    const results = e.results ?? [];
    const last = results.at(-1);
    const status: KumaState = !last ? 'unknown' : last.success ? 'up' : 'down';
    // When the current streak began, as far back as the results go.
    let since: number | undefined;
    for (let i = results.length - 1; i >= 0 && results[i].success === last?.success; i--) since = Date.parse(results[i].timestamp ?? '') || since;
    const failed = last?.conditionResults?.find((c) => !c.success)?.condition;
    const ok = results.filter((r) => r.success).length;
    return {
      id: `gatus-${e.key ?? e.name}`,
      name: e.name ?? e.key ?? 'endpoint',
      group: e.group ?? '',
      status,
      ping: last?.duration != null ? Math.round(last.duration / 1e6) : undefined,
      uptime24: results.length ? Math.round((ok / results.length) * 1000) / 10 : undefined,
      since,
      msg: status === 'down' ? (last?.errors?.[0] ?? failed) : undefined,
      beats: results.slice(-30).map((r) => (r.success ? 'up' : 'down')),
    };
  });
}

export interface Healthcheck {
  name?: string;
  slug?: string;
  tags?: string;
  status?: string;
  last_ping?: string | null;
  /** Null for a check that is down, so it can't say whether the job failed or went quiet. */
  next_ping?: string | null;
  /** Seconds between pings. Checks on a cron schedule have `schedule` instead and no timeout. */
  timeout?: number;
  schedule?: string;
  /** Seconds a ping may run late before the check goes down. */
  grace?: number;
  /** What a read-only key identifies a check by. A read-write key sends `uuid` instead. */
  unique_key?: string;
  uuid?: string;
  ping_url?: string;
}

const HC_STATE: Record<string, KumaState> = { up: 'up', started: 'up', grace: 'pending', down: 'down', paused: 'maintenance', new: 'unknown' };

/**
 * A check is a job that should ping in on time: late (grace) waits, down is down.
 * Down comes two ways, and they mean different things: the job went quiet, or it
 * pinged /fail on time. Still inside its deadline means the job said so itself.
 * The deadline is the last ping plus the period and the grace: Healthchecks
 * sends no `next_ping` for a check that is down, whichever way it got there.
 * A check on a cron schedule has no period to add, so it reads as quiet.
 */
export function fromHealthchecks(rows: Healthcheck[], now = Date.now()): KumaMonitor[] {
  return rows.map((c) => {
    const status = HC_STATE[c.status ?? ''] ?? 'unknown';
    const last = c.last_ping ? Date.parse(c.last_ping) : undefined;
    const due = last != null && c.timeout != null ? last + (c.timeout + (c.grace ?? 0)) * 1000 : NaN;
    const reported = status === 'down' && now < due;
    return {
      // A check with no slug sends an empty one, which is no id at all.
      id: `hc-${c.unique_key || c.uuid || c.slug || c.name}`,
      name: c.name || c.slug || 'check',
      group: c.tags ?? '',
      status,
      since: status === 'down' ? last : undefined,
      msg: status === 'down' && !last ? 'Never pinged' : undefined,
      ...(reported && { reported }),
      beats: [],
    };
  });
}

export function gatusAdapter(): Adapter<UptimeKumaData> {
  const { url } = config.gatus!;
  return {
    id: 'gatus',
    label: 'Gatus',
    intervalMs: 60 * SECOND,
    async fetch() {
      const rows = await getJson<GatusEndpoint[]>(`${url}/api/v1/endpoints/statuses?pageSize=30`);
      return { link: url, monitors: fromGatus(Array.isArray(rows) ? rows : []) };
    },
  };
}

export function healthchecksAdapter(): Adapter<UptimeKumaData> {
  const { url, key } = config.healthchecks!;
  return {
    id: 'healthchecks',
    label: 'Healthchecks',
    intervalMs: 60 * SECOND,
    async fetch() {
      const body = await getJson<{ checks?: Healthcheck[] }>(`${url}/api/v3/checks/`, { headers: { 'X-Api-Key': key } });
      return { link: url, monitors: fromHealthchecks(body.checks ?? []) };
    },
  };
}

// Mailcow: GET /api/v1/get/status/containers and /api/v1/get/mailq/all with
// a read-only key (X-API-Key), allowed only from the address Patchboard comes from.
// Each container is a monitor; the mail queue is one more, down past queueMax.

export interface MailcowContainer {
  container?: string;
  state?: string;
  started_at?: string;
}

export function fromMailcow(containers: Record<string, MailcowContainer>, queue: unknown[], queueMax: number): KumaMonitor[] {
  const out: KumaMonitor[] = Object.entries(containers)
    .filter(([, c]) => c && typeof c === 'object' && c.container)
    .map(([key, c]) => {
      const up = c.state === 'running';
      return {
        id: `mailcow-${key}`,
        name: `Mailcow ${(c.container ?? key).replace(/-mailcow$/, '')}`,
        group: 'Mailcow',
        status: up ? 'up' : 'down',
        since: up ? Date.parse(c.started_at ?? '') || undefined : undefined,
        msg: up ? undefined : `state ${c.state ?? 'unknown'}`,
        beats: [],
      } satisfies KumaMonitor;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const waiting = queue.length;
  out.push({
    id: 'mailcow-queue',
    name: 'Mail queue',
    group: 'Mailcow',
    status: waiting > queueMax ? 'down' : 'up',
    msg: waiting ? `${waiting} mail${waiting === 1 ? '' : 's'} waiting` : undefined,
    beats: [],
  });
  return out;
}

export function mailcowAdapter(): Adapter<UptimeKumaData> {
  const { url, key, queueMax } = config.mailcow!;
  const headers = { 'X-API-Key': key };
  return {
    id: 'mailcow',
    label: 'Mailcow',
    intervalMs: 60 * SECOND,
    async fetch() {
      const [containers, queue] = await Promise.all([
        getJson<Record<string, MailcowContainer>>(`${url}/api/v1/get/status/containers`, { headers }),
        getJson<unknown[]>(`${url}/api/v1/get/mailq/all`, { headers }),
      ]);
      return { link: url, monitors: fromMailcow(containers ?? {}, Array.isArray(queue) ? queue : [], queueMax) };
    },
  };
}
