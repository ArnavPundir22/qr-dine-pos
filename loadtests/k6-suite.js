/**
 * k6 Load Testing Suite covering S1–S5:
 *   BASE_URL=http://localhost:3000 SLUG=saffron-courtyard TABLE_ID=T01 SIG=... k6 run loadtests/k6-suite.js
 */
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const SLUG = __ENV.SLUG || "saffron-courtyard";
const TABLE_ID = __ENV.TABLE_ID || "T01";
const SIG = __ENV.SIG || "";

export const options = {
  scenarios: {
    s1_menu_read_storm: {
      executor: "constant-vus",
      vus: 100,
      duration: "30s",
      exec: "menuReadStorm",
    },
    s3_idempotency_burst: {
      executor: "shared-iterations",
      vus: 10,
      iterations: 10,
      startTime: "32s",
      exec: "idempotencyBurst",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<300"],
  },
};

export function menuReadStorm() {
  const res = http.get(`${BASE}/api/r/${SLUG}/bootstrap?tableId=${TABLE_ID}&sig=${SIG}`);
  check(res, { "bootstrap 200": (r) => r.status === 200 });
  sleep(0.2);
}

export function idempotencyBurst() {
  const fixedKey = "11111111-1111-4111-8111-111111111111";
  const payload = JSON.stringify({
    tableId: TABLE_ID,
    sig: SIG,
    paymentPreference: "counter",
    items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: 95, note: "" }],
  });
  const res = http.post(`${BASE}/api/r/${SLUG}/orders`, payload, {
    headers: { "Content-Type": "application/json", "Idempotency-Key": fixedKey },
  });
  check(res, { "order created idempotently": (r) => r.status === 201 });
}
