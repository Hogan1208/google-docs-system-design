'use strict';
/* Minimal metrics: per-second counters with 60 s history and a rolling latency window with percentiles. */

class Rate {
  constructor() {
    this.cur = 0;
    this.hist = []; // completed seconds, newest last (max 60)
    this.total = 0;
  }
  mark(n = 1) {
    this.cur += n;
    this.total += n;
  }
  roll() {
    this.hist.push(this.cur);
    if (this.hist.length > 60) this.hist.shift();
    this.cur = 0;
  }
  /** average over the last k completed seconds */
  perSec(k = 3) {
    const h = this.hist.slice(-k);
    return h.length ? h.reduce((a, b) => a + b, 0) / h.length : 0;
  }
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

class Latency {
  constructor(windowSec = 10) {
    this.windowSec = windowSec;
    this.buckets = [[]]; // one array of samples per second
    this.series = []; // [{p50,p95,p99,n}] per second, 60 s
  }
  record(ms) {
    const b = this.buckets[this.buckets.length - 1];
    if (b.length < 5000) b.push(ms);
  }
  roll() {
    const last = this.buckets[this.buckets.length - 1].slice().sort((a, b) => a - b);
    this.series.push({ p50: pct(last, 50), p95: pct(last, 95), p99: pct(last, 99), n: last.length });
    if (this.series.length > 60) this.series.shift();
    this.buckets.push([]);
    if (this.buckets.length > this.windowSec) this.buckets.shift();
  }
  summary() {
    const all = [].concat(...this.buckets).sort((a, b) => a - b);
    return { n: all.length, p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), max: all.length ? all[all.length - 1] : 0 };
  }
}

class Metrics {
  constructor() {
    this.rates = new Map();
    this.lat = new Map();
    this.timer = setInterval(() => this.roll(), 1000);
    this.timer.unref();
  }
  rate(name) {
    if (!this.rates.has(name)) this.rates.set(name, new Rate());
    return this.rates.get(name);
  }
  latency(name) {
    if (!this.lat.has(name)) this.lat.set(name, new Latency());
    return this.lat.get(name);
  }
  roll() {
    for (const r of this.rates.values()) r.roll();
    for (const l of this.lat.values()) l.roll();
  }
  stop() {
    clearInterval(this.timer);
  }
}

module.exports = { Metrics, Rate, Latency, pct };
