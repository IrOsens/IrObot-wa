// ,net: network probes (DNS, latency, download speed) for the owner.
import { logger } from '../logger.js';
import os from 'node:os';
import { sendText } from '../messaging.js';
import dns from 'node:dns/promises';
import { formatBytes } from '../tools.js';

export async function handleNet(jid) {
  const started = Date.now();
  const [publicIp, trace, dnsInfo, latency, download] = await Promise.all([
    fetchText('https://api.ipify.org?format=text', 5000).catch(async (error) => { await logger.warn('Network probe failed', { error: error.message }); return 'gagal'; }),
    fetchText('https://www.cloudflare.com/cdn-cgi/trace', 5000).catch(() => ''),
    getDnsInfo(),
    measureHttpLatency('https://www.cloudflare.com/cdn-cgi/trace'),
    measureDownloadSpeed('https://speed.cloudflare.com/__down?bytes=1048576')
  ]);
  const traceMap = parseCloudflareTrace(trace);
  const nets = Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && !item.internal)
    .map((item) => `${item.family} ${item.address}`)
    .slice(0, 8);
  await sendText(jid, [
    'Network info:',
    `Public IP: ${publicIp}`,
    traceMap.loc ? `Lokasi CF: ${traceMap.loc}` : null,
    traceMap.colo ? `Cloudflare colo: ${traceMap.colo}` : null,
    `DNS lookup: ${dnsInfo}`,
    `HTTP latency: ${latency}`,
    `Download test: ${download}`,
    `Local IP: ${nets.join(', ') || 'unavailable'}`,
    `Selesai dalam ${Date.now() - started}ms`
  ].filter(Boolean).join('\n'));
}

export async function fetchText(url, timeoutMs = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.text()).trim();
}

export async function getDnsInfo() {
  const start = Date.now();
  try {
    const addresses = await dns.resolve4('cloudflare.com');
    return `${Date.now() - start}ms (${addresses.slice(0, 3).join(', ')})`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

export async function measureHttpLatency(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000), cache: 'no-store' });
    return `${Date.now() - start}ms (HTTP ${response.status})`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

export async function measureDownloadSpeed(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const seconds = Math.max(0.001, (Date.now() - start) / 1000);
    const mbps = (buffer.length * 8) / seconds / 1_000_000;
    return `${formatBytes(buffer.length)} in ${seconds.toFixed(2)}s (${mbps.toFixed(2)} Mbps)`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

export function parseCloudflareTrace(text) {
  const result = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const [key, ...rest] = line.split('=');
    if (key) result[key] = rest.join('=');
  }
  return result;
}
